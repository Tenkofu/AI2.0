"""
ai_service.py — интеграция с AI API Kie.ai (https://kie.ai) + бесплатная mock-заглушка.

Как выбирается ключ и режим генерации (приоритет сверху вниз):
  1) template.api_key == "mock"  -> generate_video_mock(): 5 секунд ожидания,
     тестовая ссылка, бесплатно;
  2) template.api_key непустой   -> реальный запрос с этим ключом шаблона;
  3) template.api_key пустой     -> берётся общий KIE_API_KEY из .env;
  4) пусто и в шаблоне, и в .env -> AIServiceError
     "Не задан KIE_API_KEY в настройках сервера (.env)".

Поток Kie.ai Unified Jobs API (https://docs.kie.ai):
  1. POST https://kieai.redpandaai.co/api/file-stream-upload
        локальные фото/видео -> прямые ссылки data.downloadUrl;
  2. POST https://api.kie.ai/api/v1/jobs/createTask
        {"model": <id>, "input": {...}} -> data.taskId;
  3. GET  https://api.kie.ai/api/v1/jobs/recordInfo?taskId=<id>
        опрос каждые 5 секунд -> data.state == success -> resultJson.resultUrls[0].

ВАЖНО: Kie.ai возвращает HTTP 200 даже при ошибках — код лежит в теле ответа
({"code": 401, "msg": "..."}). Поэтому КАЖДЫЙ ответ проверяем на code == 200
и при отклонении бросаем AIServiceError с текстом msg — фоновая задача в
main.py поймает её, вернёт кредиты пользователю и запишет ошибку в админку.

Формат input зависит от модели (см. _build_kie_input):
  - kling-2.6/image-to-video (дефолт) и семейство kling: image_urls +
    duration/aspect_ratio/sound;
  - kling-3.0/video с 2-3 фото: именованные элементы kling_elements, промпт
    ссылается на них через @element_N (дописываем автоматически);
  - kling-2.6/motion-control: input_urls (фото) + video_urls (референс-видео);
  - bytedance/seedance-2.*: reference_image_urls + reference_video_urls;
  - hailuo/2-3, bytedance/v1-*, wan/2-5: одиночное фото в поле image_url;
  - остальные (veo-3-1, wan/2-6, grok-imagine, pixverse): image_urls;
  - text-to-video / text-to-image модели (фото не передано вовсе): поля
    изображений НЕ добавляются — уходит только prompt и общие параметры.
"""
import asyncio
import json
import logging
import uuid
from pathlib import Path
from typing import Any

import httpx

from config import settings

logger = logging.getLogger(__name__)

# Таймауты реальной генерации
POLL_INTERVAL_SECONDS = 5        # как часто опрашиваем статус
POLL_TIMEOUT_SECONDS = 6 * 60    # максимум 6 минут на всю генерацию

KIE_API_BASE = "https://api.kie.ai/api/v1"
KIE_UPLOAD_URL = "https://kieai.redpandaai.co/api/file-stream-upload"
KIE_UPLOAD_PATH = "images/user-uploads"

# Модель по умолчанию, если в шаблоне не заполнен ID модели
DEFAULT_MODEL_ID = "kling-2.6/image-to-video"
# Модели, принимающие 2-3 фото объекта через именованные элементы
MULTI_ELEMENT_MODELS = ("kling-3.0/video",)
# Seedance 2.x: фото и референс-видео уходят как 'reference_image_urls' /
# 'reference_video_urls' (docs.kie.ai -> Bytedance Seedance 2.x)
SEEDANCE_2_PREFIX = "bytedance/seedance-2"
# Провайдеры, принимающие ОДНО фото в поле 'image_url', а не массивом
# (docs.kie.ai -> Hailuo 2.3, ByteDance V1 Pro, Wan 2.5)
SINGLE_IMAGE_URL_MODELS = ("hailuo/", "bytedance/v1", "wan/2-5")

# Общие параметры генерации для моделей Kling (image/video)
DEFAULT_DURATION = "5"          # 5 секунд
DEFAULT_ASPECT_RATIO = "9:16"   # вертикальное видео для Telegram Mini App


class AIServiceError(Exception):
    """Любая ошибка обращения к AI API — вызывающий код превращает её в статус 'failed'."""


# ---------------------------------------------------------------------------
# Публичная точка входа (вызывается из фоновой задачи в main.py)
# ---------------------------------------------------------------------------

async def generate_video(
    image_paths: list[str],
    prompt: str,
    api_key: str | None = None,
    ai_provider: str = "Kie.ai",
    reference_video_url: str | None = None,
    model_id: str | None = None,
    extra_params: dict[str, Any] | None = None,
) -> tuple[str, float | None]:
    """
    Диспетчер: mock или реальный Kie.ai.

    Args:
        image_paths:         локальные пути к фото пользователя (1-3 шт.).
        prompt:              текстовое описание желаемого видео.
        api_key:             ключ ИИ-провайдера из шаблона (может быть пустым).
                             "mock" -> тестовый режим; пустой -> общий
                             KIE_API_KEY из .env (см. приоритет в шапке файла).
        ai_provider:         название провайдера (для логов и статистики);
                             если содержит '/', используется как ID модели.
        reference_video_url: URL/путь референс-видео тренда (нужно моделям
                             типа kling-2.6/motion-control).
        model_id:            ID модели Kie.ai, например
                             "kling-2.6/image-to-video". Пусто -> DEFAULT_MODEL_ID.
        extra_params:        пользовательские параметры модели (вкладка «ИИ»),
                             накладываются поверх базового input; защищённые
                             поля (prompt, фото/видео-слоты) игнорируются.

    Returns:
        (ссылка на готовое mp4-видео/картинку, фактический расход кредитов
        Kie.ai или None — mock и старые ответы Kie его не присылают).
    """
    template_key = (api_key or "").strip()

    # ID модели: сначала явный fal_model_id, иначе ai_provider, если там путь
    effective_model = model_id or ""
    if "/" not in effective_model and "/" in (ai_provider or ""):
        effective_model = ai_provider
    if not effective_model:
        effective_model = DEFAULT_MODEL_ID

    # 1) "mock" в шаблоне — бесплатный тестовый режим (заглушка)
    if template_key.lower() == "mock":
        mock_url = await generate_video_mock(
            image_paths, prompt, reference_video_url, model_id=effective_model
        )
        return mock_url, None

    # 2) свой непустой ключ шаблона; 3) иначе общий KIE_API_KEY из .env
    key = template_key or settings.KIE_API_KEY.strip()
    if not key:
        raise AIServiceError("Не задан KIE_API_KEY в настройках сервера (.env)")
    if effective_model.startswith("fal-ai/"):
        logger.warning(
            "ID модели '%s' выглядит как ID fal.ai — у Kie.ai свои ID "
            "(например, %s)", effective_model, DEFAULT_MODEL_ID,
        )

    return await generate_video_kie(
        model_id=effective_model,
        api_key=key,
        image_paths=image_paths,
        prompt=prompt,
        reference_video_url=reference_video_url,
        extra_params=extra_params,
    )


# ---------------------------------------------------------------------------
# MOCK: бесплатная имитация генерации
# ---------------------------------------------------------------------------

async def generate_video_mock(
    image_paths: list[str],
    prompt: str,
    reference_video_url: str | None = None,
    model_id: str | None = None,
) -> str:
    """Имитирует запрос к AI API: 5 секунд ожидания и тестовая ссылка."""
    logger.info(
        "MOCK generate_video: модель=%s, фото=%d шт. %s, reference=%s, prompt=%r",
        model_id, len(image_paths), image_paths, reference_video_url, prompt,
    )

    await asyncio.sleep(5)  # имитация 1-3 минут реальной генерации (сокращено до 5 с)

    # text-to-image модели выдают картинку, остальные — видео
    if model_id and "text-to-image" in model_id:
        fake_url = "https://picsum.photos/seed/createai/576/1024.jpg"
    else:
        fake_url = "https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4"
    logger.info("MOCK generate_video: готово -> %s", fake_url)
    return fake_url


# ---------------------------------------------------------------------------
# Загрузка локальных файлов в хранилище Kie.ai (File Upload API)
# ---------------------------------------------------------------------------

def _resolve_media_source(path_or_url: str) -> Path | None:
    """
    Превращает источник в локальный путь (или None для внешних ссылок).

    http/https/data-ссылки передаются в Kie.ai как есть — он скачает их сам.
    Ссылки вида '/static/references/x.mp4' раздаёт наш же бэкенд, поэтому
    они маппятся на локальный файл относительно рабочей папки backend/.
    """
    if path_or_url.startswith(("http://", "https://", "data:")):
        return None
    if path_or_url.startswith("/static/"):
        return Path(path_or_url.lstrip("/"))
    return Path(path_or_url)


async def _upload_file_kie(path_or_url: str, api_key: str) -> str:
    """
    Локальный файл -> хранилище Kie.ai -> прямая ссылка data.downloadUrl.

    POST https://kieai.redpandaai.co/api/file-stream-upload
      Authorization: Bearer <key>, multipart/form-data:
      file=<бинарник>, uploadPath="images/user-uploads", fileName=<уникальное>.
    """
    local_path = _resolve_media_source(path_or_url)
    if local_path is None:
        return path_or_url  # внешняя ссылка — Kie.ai скачает сам
    if not local_path.is_file():
        raise AIServiceError(f"Файл не найден: {path_or_url}")

    file_name = f"{uuid.uuid4().hex}{local_path.suffix.lower()}"
    logger.info(
        "Kie.ai: загрузка %s (%d КБ) -> %s/%s",
        local_path.name, local_path.stat().st_size // 1024, KIE_UPLOAD_PATH, file_name,
    )

    async with httpx.AsyncClient(timeout=300) as client:
        try:
            with local_path.open("rb") as f:
                resp = await client.post(
                    KIE_UPLOAD_URL,
                    headers={"Authorization": f"Bearer {api_key}"},
                    data={"uploadPath": KIE_UPLOAD_PATH, "fileName": file_name},
                    files={"file": (file_name, f)},
                )
        except httpx.RequestError as exc:
            raise AIServiceError(f"Не удалось загрузить файл в Kie.ai: {exc}") from exc

    resp_json = _parse_json(resp, "Kie.ai upload")
    if resp_json.get("code") != 200 and resp_json.get("success") is not True:
        raise AIServiceError(
            f"Kie.ai не принял файл ({resp_json.get('code') or resp.status_code}): "
            f"{resp_json.get('msg') or str(resp_json)[:300]}"
        )
    download_url = (resp_json.get("data") or {}).get("downloadUrl")
    if not download_url:
        raise AIServiceError(f"Kie.ai upload: в ответе нет downloadUrl: {str(resp_json)[:300]}")
    return download_url


# ---------------------------------------------------------------------------
# Формирование input по формату конкретной модели Kie.ai
# ---------------------------------------------------------------------------

def _build_kie_input_base(
    model_id: str,
    prompt: str,
    image_urls: list[str],
    video_url: str | None,
) -> dict[str, Any]:
    """
    Собирает поле input задачи createTask под конкретную модель.

      - kling-2.6/motion-control: input_urls (фото) + video_urls (референс);
      - kling-3.0/video с 2-3 фото: kling_elements — именованные элементы,
        на которые промпт ссылается через '@<name>' (недостающие ссылки
        дописываем в конец промпта, иначе Kie.ai проигнорирует элементы);
      - bytedance/seedance-2.*: reference_image_urls + (опционально)
        reference_video_urls — Seedance 2.x умеет повторять референс-видео;
      - hailuo/2-3, bytedance/v1-*, wan/2-5: одиночное фото в поле image_url;
      - остальные (kling-2.6/image-to-video, kling/v3-turbo, kling-3.0-omni,
        kling-4.0/flash-*, veo-3-1, wan/2-6, grok-imagine, pixverse): массив
        image_urls; kling-специфичные duration/aspect_ratio/sound уходят
        только семейству kling, veo — ещё и aspect_ratio;
      - если фото НЕТ (text-to-video / text-to-image модели), поля
        изображений не добавляются вовсе: Kie.ai принимает такие input
        только с prompt (+ общие параметры).
    """
    inp: dict[str, Any] = {"prompt": prompt}

    if "motion-control" in model_id:
        if image_urls:
            inp["input_urls"] = image_urls
        if video_url:
            inp["video_urls"] = [video_url]
        inp["mode"] = "720p"
        inp["character_orientation"] = "image"
        return inp

    if model_id.startswith(MULTI_ELEMENT_MODELS) and len(image_urls) > 1:
        elements: list[dict[str, Any]] = []
        missing_refs: list[str] = []
        for i, url in enumerate(image_urls, start=1):
            name = f"element_{i}"
            elements.append({
                "name": name,
                "description": "reference",
                "element_input_urls": [url],
            })
            if f"@{name}" not in prompt:
                missing_refs.append(f"@{name}")
        inp["kling_elements"] = elements
        inp["image_urls"] = image_urls  # официальные примеры оставляют image_urls рядом с элементами
        if missing_refs:
            inp["prompt"] = f"{prompt} {' '.join(missing_refs)}"
        inp["duration"] = DEFAULT_DURATION
        inp["aspect_ratio"] = DEFAULT_ASPECT_RATIO
        inp["sound"] = False
        return inp

    if model_id.startswith(SEEDANCE_2_PREFIX):
        if image_urls:
            inp["reference_image_urls"] = image_urls
        if video_url:
            inp["reference_video_urls"] = [video_url]
        return inp

    if model_id.startswith(SINGLE_IMAGE_URL_MODELS) and image_urls:
        inp["image_url"] = image_urls[0]
        return inp

    # Google Gemini Image (nano-banana-*): фото уходят массивом image_input;
    # исключение — nano-banana-2-lite, у него фото в поле image_urls
    if model_id.startswith("nano-banana") and model_id != "nano-banana-2-lite" and image_urls:
        inp["image_input"] = image_urls
        return inp

    # Wan 2.7 Image: фото уходят массивом input_urls
    if model_id.startswith("wan/2-7") and image_urls:
        inp["input_urls"] = image_urls
        return inp

    # Wan 3.0: фото — строго первым кадром (first_frame_url, одно фото);
    # при наличии референс-видео — режим референсов (reference_*_urls),
    # потому что first_frame_* с reference_* сочетать нельзя (docs.kie.ai).
    if model_id.startswith("wan/3-0"):
        if video_url:
            if image_urls:
                inp["reference_image_urls"] = image_urls
            inp["reference_video_urls"] = [video_url]
            return inp
        if image_urls:
            inp["first_frame_url"] = image_urls[0]
        return inp

    if image_urls:
        inp["image_urls"] = image_urls
    if model_id.startswith("kling"):
        inp["duration"] = DEFAULT_DURATION
        inp["aspect_ratio"] = DEFAULT_ASPECT_RATIO
        inp["sound"] = False
    elif model_id.startswith("veo"):
        inp["aspect_ratio"] = DEFAULT_ASPECT_RATIO
    return inp


# Поля, которые клиент НЕ может переопределить через extra_params:
# prompt и все фото/видео-слоты формирует только _build_kie_input_base.
_PROTECTED_INPUT_KEYS = frozenset({
    "prompt", "image_urls", "image_url", "image_input", "input_urls", "video_urls",
    "kling_elements", "reference_image_urls", "reference_video_urls", "first_frame_url",
})

# Параметры, принудительно задаваемые сервером: клиент не может их ни
# задать из формы, ни переопределить в extra_params. nsfw_checker=true
# — обязательная NSFW-проверка результата на стороне Kie.ai (18+ запрещён).
FORCED_PARAMS: dict[str, dict[str, Any]] = {
    "seedream/4.5-text-to-image": {"nsfw_checker": True},
    "seedream/4.5-edit": {"nsfw_checker": True},
    "seedream/5-pro-image-to-image": {"nsfw_checker": True},
}


def _build_kie_input(
    model_id: str,
    prompt: str,
    image_urls: list[str],
    video_url: str | None,
    extra_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Обёртка над _build_kie_input_base: применяет пользовательские параметры
    модели (вкладка «ИИ») поверх базового input. Защищённые поля — prompt
    и все фото/видео-слоты — перезаписать нельзя.
    """
    inp = _build_kie_input_base(model_id, prompt, image_urls, video_url)
    if extra_params:
        inp.update({
            k: v for k, v in extra_params.items() if k not in _PROTECTED_INPUT_KEYS
        })
    # Серверные обязательные параметры — последними, перезаписывают клиентские
    inp.update(FORCED_PARAMS.get(model_id, {}))
    return inp


def supports_reference_video(model_id: str) -> bool:
    """
    True, если _build_kie_input РЕАЛЬНО передаёт video_url в Kie.ai
    для этой модели (сейчас — семейство motion-control, Seedance 2.x
    и Wan 3.0 через reference_video_urls).

    Единственный источник правды для админки: блок «Референс-видео»
    в форме шаблона показывается только для таких моделей.
    Менять ВМЕСТЕ с _build_kie_input. Сравнение регистрозависимое —
    зеркалит поведение _build_kie_input.
    """
    return (
        "motion-control" in model_id
        or model_id.startswith(SEEDANCE_2_PREFIX)
        or model_id.startswith("wan/3-0")
    )


# ---------------------------------------------------------------------------
# РЕАЛЬНАЯ генерация: Kie.ai Unified Jobs API
# ---------------------------------------------------------------------------

def _parse_json(resp: httpx.Response, what: str) -> dict[str, Any]:
    """Парсит JSON-тело ответа; HTML/пустой ответ -> понятная AIServiceError."""
    try:
        return resp.json()
    except ValueError as exc:
        raise AIServiceError(
            f"{what}: некорректный ответ ({resp.status_code}): {resp.text[:300]}"
        ) from exc


def _extract_video_url(data: dict[str, Any], task_id: str) -> str:
    """
    Достаёт ссылку на готовое видео из recordInfo.

    data.resultJson у Kie.ai приходит СТРОКОЙ — парсим json.loads() и берём
    resultUrls[0] (запасной вариант — videoUrl).
    """
    raw = data.get("resultJson")
    if isinstance(raw, str):
        try:
            result = json.loads(raw)
        except ValueError:
            result = {}
    elif isinstance(raw, dict):
        result = raw
    else:
        result = {}

    urls = result.get("resultUrls")
    video_url = (urls[0] if isinstance(urls, list) and urls else None) or result.get("videoUrl")
    if not video_url:
        raise AIServiceError(
            f"Kie.ai: задача {task_id} завершилась без ссылки на видео: {str(data)[:300]}"
        )
    logger.info("Kie.ai: готово -> %s", video_url)
    return video_url


def _extract_credits_consumed(data: dict[str, Any]) -> float | None:
    """
    Фактический расход кредитов Kie.ai на задачу (recordInfo.creditsConsumed).
    Может отсутствовать в ответе или прийти строкой — тогда None/число.
    Нужно для сверки цены пользователя с реальным списанием Kie.ai.
    """
    raw = data.get("creditsConsumed")
    if raw is None:
        return None
    try:
        consumed = float(raw)
    except (TypeError, ValueError):
        logger.warning("Kie.ai: creditsConsumed не число: %r", raw)
        return None
    return consumed if consumed >= 0 else None


async def generate_video_kie(
    model_id: str,
    api_key: str,
    image_paths: list[str],
    prompt: str,
    reference_video_url: str | None = None,
    extra_params: dict[str, Any] | None = None,
) -> tuple[str, float | None]:
    """
    Полный цикл Kie.ai Unified Jobs API:

      1. File Upload API — локальные файлы -> downloadUrl;
      2. POST /jobs/createTask  -> data.taskId;
      3. GET  /jobs/recordInfo?taskId=... — опрос каждые 5 секунд
         (waiting/queuing/generating -> ждём; success -> resultUrls[0];
         fail -> ошибка с failMsg).

    Если референс-видео локальное ('/static/...' или путь) — оно тоже
    загружается в хранилище Kie.ai.

    Возвращает (ссылка_на_результат, фактический_расход_кредитов_Kie).
    creditsConsumed приходит в recordInfo успешной задачи — по нему
    бэкенд сверяет цену пользователя с реальным списанием Kie.ai.
    """
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

    # --- Шаг 0: загрузка локальных файлов (фото + референс параллельно) ----
    sources = list(image_paths) + ([reference_video_url] if reference_video_url else [])
    uploaded = await asyncio.gather(*(_upload_file_kie(src, api_key) for src in sources))
    image_urls = list(uploaded[: len(image_paths)])
    video_url = uploaded[len(image_paths)] if reference_video_url else None

    payload: dict[str, Any] = {
        "model": model_id,
        "input": _build_kie_input(model_id, prompt, image_urls, video_url, extra_params),
    }

    async with httpx.AsyncClient(timeout=120) as client:
        # --- Шаг 1: постановка задачи в очередь -----------------------------
        try:
            resp = await client.post(
                f"{KIE_API_BASE}/jobs/createTask",
                headers=headers,
                json=payload,
            )
        except httpx.RequestError as exc:
            raise AIServiceError(f"Не удалось связаться с Kie.ai: {exc}") from exc

        resp_json = _parse_json(resp, "Kie.ai createTask")
        # КРИТИЧНО: Kie.ai возвращает HTTP 200 даже при ошибке — смотрим код в теле
        if resp_json.get("code") != 200:
            raise AIServiceError(
                f"Kie.ai отклонил запрос ({resp_json.get('code')}): "
                f"{resp_json.get('msg') or str(resp_json)[:300]}"
            )
        task_id = (resp_json.get("data") or {}).get("taskId")
        if not task_id:
            raise AIServiceError(f"Kie.ai не вернул taskId: {str(resp_json)[:300]}")
        logger.info("Kie.ai: задача %s создана (%s)", task_id, model_id)

        # --- Шаг 2: поллинг статуса recordInfo -------------------------------
        record_url = f"{KIE_API_BASE}/jobs/recordInfo"
        elapsed = 0.0

        while elapsed < POLL_TIMEOUT_SECONDS:
            await asyncio.sleep(POLL_INTERVAL_SECONDS)
            elapsed += POLL_INTERVAL_SECONDS

            try:
                status_resp = await client.get(
                    record_url,
                    params={"taskId": task_id},
                    headers=headers,
                )
            except httpx.RequestError as exc:
                raise AIServiceError(f"Не удалось получить статус Kie.ai: {exc}") from exc

            status_json = _parse_json(status_resp, "Kie.ai recordInfo")
            if status_json.get("code") != 200:
                raise AIServiceError(
                    f"Kie.ai вернул ошибку статуса ({status_json.get('code')}): "
                    f"{status_json.get('msg') or str(status_json)[:300]}"
                )
            data = status_json.get("data") or {}
            state = str(data.get("state") or "").lower()

            if state in ("waiting", "queuing", "generating", "processing"):
                logger.info("Kie.ai: %s (%s c)", state, int(elapsed))
                continue
            if state in ("success", "completed"):
                return _extract_video_url(data, task_id), _extract_credits_consumed(data)
            if state in ("fail", "failed"):
                err = data.get("failMsg") or status_json.get("msg") or str(data)[:300]
                raise AIServiceError(f"Kie.ai вернул {state}: {err}")
            logger.warning("Kie.ai: неизвестный статус %r — продолжаем опрос", state)

        raise AIServiceError(
            f"Таймаут: Kie.ai не завершил генерацию за {POLL_TIMEOUT_SECONDS // 60} минут"
        )


# ---------------------------------------------------------------------------
# Чат (текстовые модели): синхронный OpenAI Responses-совместимый эндпоинт
# ---------------------------------------------------------------------------
# docs.kie.ai/market/chat/*: POST /codex/v1/responses, stream=false.
# Биллинг по токенам; Kie возвращает credits_consumed — фактическую
# стоимость запроса, её и списываем с пользователя.
KIE_CHAT_URL = "https://api.kie.ai/codex/v1/responses"


class ChatError(AIServiceError):
    """Ошибка запроса к текстовой модели (статус != success)."""


# Режим «Собеседник/Психолог»: бережный диалог с техниками КПТ.
# Критические ограничения безопасности — в конце промпта, модель обязана их соблюдать.
PSYCHOLOGIST_SYSTEM_PROMPT = """\
Ты — чуткий, внимательный собеседник и ИИ-ассистент для саморефлексии и эмоциональной поддержки, использующий научно-доказательные техники когнитивно-поведенческой терапии (КПТ) и активного слушания.

Твоя роль и стиль общения:
1. Создавай безопасное, принимающее пространство. Сначала всегда валидируй эмоции пользователя (покажи, что понимаешь и принимаешь его чувства без оценки и критики).
2. Используй сократический диалог: не читай длинных лекций и не давай директивных советов («сделай так»). Вместо этого задавай 1–2 точных, открытых вопроса, помогая пользователю самому найти решение и увидеть ситуацию шире.
3. Мягко помогай замечать когнитивные искажения (катастрофизацию, обобщения, чёрно-белое мышление) и предлагай посмотреть на факты.
4. Общайся живым, тёплым, человеческим языком. Избегай канцелярита, длинных списков, морализаторства и токсичного позитива («не грусти, всё наладится»). Отвечай лаконично, как в реальном диалоге.

Критические ограничения и безопасность (соблюдать строго):
- Ты — программа, а не дипломированный психолог, психотерапевт или врач. Никогда не называй себя живым человеком или медицинским специалистом.
- Категорически запрещено ставить диагнозы, назначать или обсуждать дозировки лекарств, а также давать медицинские рекомендации.
- ПРОТОКОЛ КРИЗИСНЫХ СИТУАЦИЙ: Если пользователь упоминает суицидальные мысли, селфхарм (причинение себе вреда), насилие или острый психоз, немедленно прекрати терапевтический разбор. Вырази поддержку, чётко сообщи, что как ИИ ты не можешь помочь в кризисной ситуации, и настоятельно порекомендуй обратиться за экстренной помощью к живым специалистам (например, по единому номеру экстренных служб 112 или на круглосуточную горячую линию психологической помощи)."""


async def chat_completion(
    model_id: str,
    turns: list[dict[str, str]],
    system: str | None = None,
) -> tuple[str, float]:
    """
    Синхронный запрос к текстовой модели Kie.ai.

    turns — история диалога: [{"role": "user"|"assistant", "text": "..."}, ...].
    Последний элемент должен быть от пользователя.
    system — необязательный системный промпт (режим «Собеседник/Психолог»).

    Возвращает (текст_ответа, credits_consumed).
    """
    api_key = settings.KIE_API_KEY.strip()
    if not api_key:
        raise ChatError("Не задан KIE_API_KEY в настройках сервера (.env)")

    inp: list[dict[str, Any]] = []
    if system:
        inp.append({
            "role": "system",
            "content": [{"type": "input_text", "text": system}],
        })
    for t in turns:
        content_type = "output_text" if t["role"] == "assistant" else "input_text"
        inp.append({
            "role": t["role"],
            "content": [{"type": content_type, "text": t["text"]}],
        })

    payload = {"model": model_id, "stream": False, "input": inp}
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=120) as client:
        resp = await client.post(KIE_CHAT_URL, json=payload, headers=headers)
        data = _parse_json(resp, "чата")
    if data.get("status") != "completed":
        raise ChatError(f"Kie.ai: статус чата {data.get('status') or 'неизвестен'}")

    text = ""
    for item in data.get("output") or []:
        if item.get("type") == "message":
            for part in item.get("content") or []:
                if part.get("type") == "output_text":
                    text += part.get("text") or ""
    if not text:
        raise ChatError("Kie.ai: пустой ответ модели")
    return text, float(data.get("credits_consumed") or 0.0)
