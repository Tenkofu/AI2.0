"""
direct_models.py — каталог ИИ для ПРЯМОГО использования (вкладка «ИИ» на
фронтенде) и валидация их параметров.

Каждая модель описывает свой набор Input-полей (как форма на kie.ai):
  name        — имя поля, ровно как в input задачи createTask;
  label       — подпись на русском для формы;
  type        — 'select' | 'boolean' | 'number' | 'text';
  options     — допустимые значения для select;
  default     — значение по умолчанию (уходит в форму клиента);
  ui          — 'select' (dropdown) | 'segmented' (кнопки-чипсы);
  hint        — серая подсказка под полем;
  min/max/integer — ограничения для number;
  char_limit  — максимум символов для text;
  placeholder — пример для пустого поля.

Поля формируются по docs.kie.ai (разделы Market -> Image/Video Models);
значения по умолчанию совпадают с тем, что _build_kie_input уже отправляет.
Промпт в fields НЕ входит: он идёт отдельным полем user_prompt.

Чтобы добавить модель в меню «ИИ»: допишите запись в DIRECT_AI_MODELS.
Ключ — точный ID модели Kie.ai. НЕ добавляйте сюда модели, которым нужен
референс-видео администратора (kling-2.6/motion-control, kling-4.0 flash):
без него генерация бессмысленна.
"""
import math

from typing import Any


def _select(name: str, label: str, options: list[str], default: str, hint: str = "", ui: str = "select") -> dict:
    return {"name": name, "label": label, "type": "select", "options": options,
            "default": default, "ui": ui, "hint": hint}


def _bool(name: str, label: str, default: bool, hint: str = "") -> dict:
    return {"name": name, "label": label, "type": "boolean", "default": default, "hint": hint}


def _num(name: str, label: str, *, default: int | float | None = None, minimum: float | None = None,
         maximum: float | None = None, integer: bool = False, hint: str = "", placeholder: str = "") -> dict:
    d: dict[str, Any] = {"name": name, "label": label, "type": "number", "integer": integer, "hint": hint}
    if default is not None:
        d["default"] = default
    if minimum is not None:
        d["min"] = minimum
    if maximum is not None:
        d["max"] = maximum
    if placeholder:
        d["placeholder"] = placeholder
    return d


def _text(name: str, label: str, *, char_limit: int | None = None, hint: str = "", placeholder: str = "") -> dict:
    d: dict[str, Any] = {"name": name, "label": label, "type": "text", "hint": hint}
    if char_limit is not None:
        d["char_limit"] = char_limit
    if placeholder:
        d["placeholder"] = placeholder
    return d


# Подсказки-константы (переиспользуются в нескольких моделях)
H_DURATION = "Длительность ролика в секундах"
H_AR_VIDEO = "Соотношение сторон кадра"
H_SOUND = "Сгенерировать звук к ролику (у Kie.ai удваивает цену генерации)"
H_RESOLUTION = "Разрешение результата"

ASPECT_KLING = ["1:1", "16:9", "9:16"]
ASPECT_WIDE = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]

DIRECT_AI_MODELS: dict[str, dict[str, Any]] = {
    # ------------------------------------------------------------------ image
    "minimax-h3/text-to-image": {
        "name": "MiniMax H3",
        "description": "Генерация изображения из текста: опишите, что нужно — модель нарисует",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 4,
        "cost_usd": 0.0,
        "ai_provider": "MiniMax",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["auto", "1:1", "5:4", "4:3", "3:2", "16:9", "21:9", "4:5", "3:4", "2:3", "9:16"],
                    "auto", "auto — модель сама подберёт формат под промпт"),
            _select("resolution", "Разрешение", ["1K", "2K", "4K"], "2K",
                    "1K ~ 1 Мп, 2K ~ 4 Мп, 4K ~ 16 Мп", ui="segmented"),
            _bool("expand_prompt", "Расширять промпт", True,
                  "Модель перепишет промпт в детальное описание — обычно улучшает результат"),
            _select("output_format", "Формат файла", ["png", "jpeg"], "png", ui="segmented"),
        ],
    },
    # ------------------------------------------------- seedream (ByteDance)
    # Поля сверены с docs.kie.ai/market/seedream/4-5-text-to-image и 4-5-edit:
    # prompt <= 3000, обязательные aspect_ratio и quality (basic = 2K, high = 4K).
    "seedream/4.5-text-to-image": {
        "name": "Seedream 4.5 — текст → картинка",
        "description": "Генерация изображения из описания: дизайн-уровень композиция и читаемый мелкий текст",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 2,
        "cost_usd": 0.033,
        "ai_provider": "ByteDance Seedream",
        "prompt_limit": 3000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"],
                    "1:1", "Обязательное поле Kie.ai"),
            _select("quality", "Качество", ["basic", "high"], "basic",
                    "basic — 2K, high — 4K (дороже вдвое)", ui="segmented"),
        ],
    },
    "seedream/4.5-edit": {
        "name": "Seedream 4.5 — редактирование фото",
        "description": "Загрузите фото и опишите изменение: стиль, материал, свет, объекты — модель перерисует",
        "kind": "image",
        "required_photos": 1,
        "price_credits": 2,
        "cost_usd": 0.033,
        "ai_provider": "ByteDance Seedream",
        "prompt_limit": 3000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"],
                    "1:1", "Обязательное поле Kie.ai"),
            _select("quality", "Качество", ["basic", "high"], "basic",
                    "basic — 2K, high — 4K (дороже вдвое)", ui="segmented"),
        ],
    },
    # ---------------------------------------------------- nano-banana-2 (Google)
    # docs.kie.ai/market/google/nanobanana2: prompt <= 20000, фото —
    # массив image_input (до 10), опциональные aspect_ratio/resolution/format.
    "nano-banana-2": {
        "name": "Nano Banana 2",
        "description": "Генерация из текста, по фото или их комбинации — модель Google Gemini Image",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 4,
        "cost_usd": 0.02,
        "ai_provider": "Google Gemini Image",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["auto", "1:1", "2:3", "3:2", "1:4", "4:1", "4:3", "3:4",
                     "4:5", "5:4", "1:8", "8:1", "9:16", "16:9", "21:9"],
                    "auto", "auto — модель подберёт формат под промпт"),
            _select("resolution", "Разрешение", ["1K", "2K", "4K"], "1K",
                    "", ui="segmented"),
            _select("output_format", "Формат файла", ["jpg", "png"], "jpg", ui="segmented"),
        ],
    },
    # ------------------------------------------------- nano-banana PRO/2.1/Lite
    # docs.kie.ai/market/google/pro-image-to-image (Nano Banana Pro):
    # prompt <= 20000, image_input (до 8), aspect_ratio, resolution, output_format.
    "nano-banana-pro": {
        "name": "NanoBanana PRO",
        "description": "Флагман Google Gemini 3 Pro Image: точный текст на картинке и детализация",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 35,
        "cost_usd": 0.0,
        "ai_provider": "Google Gemini Image",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4",
                     "9:16", "16:9", "21:9", "auto"],
                    "1:1", ""),
            _select("resolution", "Разрешение", ["1K", "2K", "4K"], "1K",
                    "", ui="segmented"),
            _select("output_format", "Формат файла", ["png", "jpg"], "png", ui="segmented"),
        ],
    },
    # docs.kie.ai/market/google/nanobanana-2-1: та же схема, что nano-banana-2
    "nano-banana-2-1": {
        "name": "NanoBanana 2.1",
        "description": "Новее Nano Banana 2: генерация из текста, по фото или их комбинации",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 25,
        "cost_usd": 0.0,
        "ai_provider": "Google Gemini Image",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["auto", "1:1", "2:3", "3:2", "1:4", "4:1", "4:3", "3:4",
                     "4:5", "5:4", "1:8", "8:1", "9:16", "16:9", "21:9"],
                    "auto", "auto — модель подберёт формат под промпт"),
            _select("resolution", "Разрешение", ["1K", "2K", "4K"], "1K",
                    "", ui="segmented"),
            _select("output_format", "Формат файла", ["jpg", "png"], "jpg", ui="segmented"),
        ],
    },
    # docs.kie.ai/market/google/nano-banana-2-lite: prompt, image_urls
    # (опционально), aspect_ratio — только эти поля.
    "nano-banana-2-lite": {
        "name": "NanoBanana 2 Lite",
        "description": "Легковесная Nano Banana: быстро и дёшево, текст или фото",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 15,
        "cost_usd": 0.0,
        "ai_provider": "Google Gemini Image",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["auto", "1:1", "2:3", "3:2", "4:3", "3:4", "9:16", "16:9", "21:9"],
                    "auto", "auto — модель подберёт формат под промпт"),
        ],
    },
    # ----------------------------------------------- seedream 5.0 pro (edit)
    # docs.kie.ai/market/seedream/5-pro-image-to-image: prompt <= 5000,
    # image_urls ОБЯЗАТЕЛЬНЫ (до 10), aspect_ratio и quality обязательны.
    "seedream/5-pro-image-to-image": {
        "name": "Seedream 5 Pro — редактирование фото",
        "description": "Флагман Seedream 5 Pro: перерисовка фото по описанию, до 10 референсов",
        "kind": "image",
        "required_photos": 1,
        "price_credits": 30,
        "cost_usd": 0.0,
        "ai_provider": "ByteDance Seedream",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"],
                    "1:1", "Обязательное поле Kie.ai"),
            _select("quality", "Качество", ["basic", "high"], "basic",
                    "basic — 1K, high — 2K (дороже вдвое)", ui="segmented"),
            _select("output_format", "Формат файла", ["png", "jpeg"], "png", ui="segmented"),
        ],
    },
    # ------------------------------------------------------- wan 2.7 (image)
    # docs.kie.ai/market/wan/2-7-image: prompt <= 5000, input_urls
    # (опционально, до 9), aspect_ratio, n, resolution 1K/2K.
    "wan/2-7-image": {
        "name": "WAN 2.7",
        "description": "Alibaba Wan: генерация по описанию, хорошо пишет текст на картинке",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 30,
        "cost_usd": 0.0,
        "ai_provider": "Alibaba Wan",
        "prompt_limit": 5000,
        "fields": [
            _select("resolution", "Разрешение", ["1K", "2K"], "2K",
                    "4K доступна у Pro-версии на Kie.ai", ui="segmented"),
        ],
    },
    # ------------------------------------------------------- gpt image 2
    # docs.kie.ai/market/gpt/gpt-image-2-text-to-image: prompt <= 20000,
    # aspect_ratio (по умолчанию auto), resolution 1K/2K/4K.
    "gpt-image-2-text-to-image": {
        "name": "GPT Image 2",
        "description": "OpenAI GPT Image 2: точное следование инструкции и плотный текст",
        "kind": "image",
        "required_photos": 0,
        "price_credits": 25,
        "cost_usd": 0.0,
        "ai_provider": "OpenAI GPT Image",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5",
                     "16:9", "9:16", "2:1", "1:2"],
                    "auto", "auto — модель подберёт формат под промпт"),
            _select("resolution", "Разрешение", ["1K", "2K", "4K"], "1K",
                    "", ui="segmented"),
        ],
    },
    # ------------------------------------------------------------------ kling
    "kling-2.6/text-to-video": {
        "name": "Kling 2.6 — текст → видео",
        "description": "Ролик из описания, со звуком или без",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 63,
        "cost_usd": 0.0,
        "ai_provider": "Kling",
        "prompt_limit": 2500,
        "fields": [
            _select("duration", "Длительность", ["5", "10"], "5", H_DURATION, ui="segmented"),
            _select("aspect_ratio", "Соотношение сторон", ASPECT_KLING, "9:16", H_AR_VIDEO),
            _bool("sound", "Звук", False, H_SOUND),
            _text("negative_prompt", "Negative prompt", char_limit=2000,
                  placeholder="чего не должно быть в кадре", hint="Необязательно"),
        ],
    },
    "kling-2.6/image-to-video": {
        "name": "Kling 2.6 — фото → видео",
        "description": "Одно фото «оживает» по промпту",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 63,
        "cost_usd": 0.0,
        "ai_provider": "Kling",
        "prompt_limit": 2500,
        "fields": [
            _select("duration", "Длительность", ["5", "10"], "5", H_DURATION, ui="segmented"),
            _bool("sound", "Звук", False, H_SOUND),
            _text("negative_prompt", "Negative prompt", char_limit=2000,
                  placeholder="чего не должно быть в кадре", hint="Необязательно"),
        ],
    },
    "kling/v3-turbo-text-to-video": {
        "name": "Kling V3 Turbo — текст → видео",
        "description": "Быстрая генерация ролика из текста, разрешение до 1080p",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 101,
        "cost_usd": 0.0,
        "ai_provider": "Kling",
        "prompt_limit": 2500,
        "fields": [
            _select("duration", "Длительность", ["3", "5", "10", "15"], "5", H_DURATION),
            _select("aspect_ratio", "Соотношение сторон", ASPECT_KLING, "9:16", H_AR_VIDEO),
            _select("resolution", "Разрешение", ["720p", "1080p"], "720p", H_RESOLUTION, ui="segmented"),
        ],
    },
    "kling/v3-turbo-image-to-video": {
        "name": "Kling V3 Turbo — фото → видео",
        "description": "Быстрее и дешевле Kling 2.6, одно фото",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 101,
        "cost_usd": 0.0,
        "ai_provider": "Kling",
        "prompt_limit": 2500,
        "fields": [
            _select("duration", "Длительность", ["3", "5", "10", "15"], "5", H_DURATION),
            _select("resolution", "Разрешение", ["720p", "1080p"], "720p", H_RESOLUTION, ui="segmented"),
        ],
    },
    "kling-3.0/video": {
        "name": "Kling 3.0 — текст → видео",
        "description": "Флагман Kling: высокое качество, режимы std/pro/4K",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 76,
        "cost_usd": 0.0,
        "ai_provider": "Kling",
        "prompt_limit": 2500,
        "fields": [
            _select("mode", "Режим качества", ["std", "pro", "4K"], "std",
                    "std — базовое, pro — высокое, 4K — максимальное разрешение", ui="segmented"),
            _select("duration", "Длительность", ["3", "5", "10", "15"], "5", H_DURATION),
            _select("aspect_ratio", "Соотношение сторон", ASPECT_KLING, "9:16", H_AR_VIDEO),
            _bool("sound", "Звук", False, H_SOUND),
        ],
    },
    "kling-3.0-omni/image-to-video": {
        "name": "Kling 3.0 Omni — фото → видео",
        "description": "Мультимодальная Omni: одно фото как первый кадр",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 76,
        "cost_usd": 0.0,
        "ai_provider": "Kling",
        "prompt_limit": 2500,
        "fields": [
            _select("duration", "Длительность", ["3", "5", "10", "15"], "5", H_DURATION),
            _select("resolution", "Разрешение", ["720p", "1080p"], "720p", H_RESOLUTION, ui="segmented"),
        ],
    },
    # -------------------------------------------------------------- bytedance
    "bytedance/seedance-2-5-flash": {
        "name": "Seedance 2.5 Flash",
        "description": "Быстрая и дешёвая: ролик по фото и описанию",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 58,
        "cost_usd": 0.0,
        "ai_provider": "ByteDance Seedance",
        "prompt_limit": 5000,
        "fields": [],
    },
    "bytedance/seedance-2-5": {
        "name": "Seedance 2.5",
        "description": "Полновесная Seedance 2.5: качество выше Flash",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 315,
        "cost_usd": 0.0,
        "ai_provider": "ByteDance Seedance",
        "prompt_limit": 5000,
        "fields": [],
    },
    "bytedance/seedance-2": {
        "name": "Seedance 2.0",
        "description": "Мультимодальные референсы: фото в ролике по описанию",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 58,
        "cost_usd": 0.0,
        "ai_provider": "ByteDance Seedance",
        "prompt_limit": 5000,
        "fields": [],
    },
    "bytedance/seedance-2-fast": {
        "name": "Seedance 2.0 Fast",
        "description": "Ускоренная версия Seedance 2.0",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 34,
        "cost_usd": 0.0,
        "ai_provider": "ByteDance Seedance",
        "prompt_limit": 5000,
        "fields": [],
    },
    "bytedance/v1-pro-image-to-video": {
        "name": "Seedance V1 Pro — фото → видео",
        "description": "Классическая Seedance: одно фото оживает по промпту",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 30,
        "cost_usd": 0.0,
        "ai_provider": "ByteDance Seedance",
        "prompt_limit": 10000,
        "fields": [
            _select("resolution", "Разрешение", ["480p", "720p", "1080p"], "720p", H_RESOLUTION),
            _select("duration", "Длительность", ["5", "10"], "5", H_DURATION, ui="segmented"),
            _bool("camera_fixed", "Зафиксировать камеру", False,
                  "Камера стоит на месте — движение только в кадре"),
        ],
    },
    "bytedance/v1-pro-text-to-video": {
        "name": "Seedance V1 Pro — текст → видео",
        "description": "Ролик из текстового описания, фото не нужно",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 30,
        "cost_usd": 0.0,
        "ai_provider": "ByteDance Seedance",
        "prompt_limit": 10000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон", ASPECT_WIDE, "9:16", H_AR_VIDEO),
            _select("resolution", "Разрешение", ["480p", "720p", "1080p"], "720p", H_RESOLUTION),
            _select("duration", "Длительность", ["5", "10"], "5", H_DURATION, ui="segmented"),
            _bool("camera_fixed", "Зафиксировать камеру", False,
                  "Камера стоит на месте — движение только в кадре"),
        ],
    },
    # ----------------------------------------------------------------- google
    "veo-3-1": {
        "name": "Veo 3.1 — фото → видео",
        "description": "Google Veo: сама придумывает и генерирует звук по сцене",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 60,
        "cost_usd": 0.0,
        "ai_provider": "Google Veo",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон", ["16:9", "9:16"], "9:16", H_AR_VIDEO),
        ],
    },
    # -------------------------------------------------------------------- wan
    "wan/2-6-text-to-video": {
        "name": "Wan 2.6 — текст → видео",
        "description": "Ролик из текстового описания, фото не нужно",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 70,
        "cost_usd": 0.0,
        "ai_provider": "Alibaba Wan",
        "prompt_limit": 5000,
        "fields": [
            _select("duration", "Длительность", ["5", "10", "15"], "5", H_DURATION, ui="segmented"),
            _select("resolution", "Разрешение", ["720p", "1080p"], "720p", H_RESOLUTION, ui="segmented"),
        ],
    },
    "wan/2-6-image-to-video": {
        "name": "Wan 2.6 — фото → видео",
        "description": "Одно фото, хорошо держит лицо и текст на экране",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 70,
        "cost_usd": 0.0,
        "ai_provider": "Alibaba Wan",
        "prompt_limit": 5000,
        "fields": [
            _select("duration", "Длительность", ["5", "10", "15"], "5", H_DURATION, ui="segmented"),
            _select("resolution", "Разрешение", ["720p", "1080p"], "720p", H_RESOLUTION, ui="segmented"),
        ],
    },
    "wan/2-5-image-to-video": {
        "name": "Wan 2.5 — фото → видео",
        "description": "Одно фото, дешёвая альтернатива Kling",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 60,
        "cost_usd": 0.0,
        "ai_provider": "Alibaba Wan",
        "prompt_limit": 5000,
        "fields": [
            _select("duration", "Длительность", ["5", "10"], "5", H_DURATION, ui="segmented"),
            _select("resolution", "Разрешение", ["720p", "1080p"], "720p", H_RESOLUTION, ui="segmented"),
        ],
    },
    # ---------------------------------------------------- wan 3.0 / 3.0 prime
    # docs.kie.ai/market/wan/3-0-video: prompt <= 20000, фото — строго
    # first_frame_url (одно, нельзя совмещать с reference_*); duration —
    # целые секунды 2..30 (с референс-видео: вход + выход <= 30);
    # resolution 480P/720P/1080P; audio по умолчанию true.
    # Биллинг per-second (kie.ai/wan3.0-video): 8 кр/с 480P, 16 — 720P,
    # 32 — 1080P; Prime (kie.ai/wan3.0-video-prime): 12.2 / 25.2 / 50.4,
    # у Prime тариф считается от (длительность входа + выхода) — фактический
    # расход при референс-видео покрывает сверка creditsConsumed.
    # База = 720P x 5с (дефолт формы): 16 x 5 = 80, Prime 25.2 x 5 = 126.
    "wan/3-0-video": {
        "name": "Wan 3.0 — фото → видео",
        "description": "Фото становится первым кадром: ролик до 30 секунд со звуком",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 80,
        "cost_usd": 0.40,
        "ai_provider": "Alibaba Wan",
        "prompt_limit": 20000,
        "fields": [
            _select("resolution", "Разрешение", ["480P", "720P", "1080P"], "720P",
                    "480P — самый дешёвый тариф", ui="segmented"),
            _select("aspect_ratio", "Соотношение сторон",
                    ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"],
                    "adaptive", "adaptive — модель подберёт формат под фото и промпт"),
            _num("duration", "Длительность (с)", default=5, minimum=2, maximum=30, integer=True,
                 hint="2–30 секунд, биллинг Kie.ai — за каждую секунду"),
            _bool("audio", "Звук", True,
                  "Ролик генерируется со звуковой дорожкой (по умолчанию у Kie.ai)"),
        ],
    },
    "wan/3-0-video-prime": {
        "name": "Wan 3.0 Prime — фото → видео",
        "description": "Старшая версия Wan 3.0: качество выше, генерация быстрее",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 126,
        "cost_usd": 0.63,
        "ai_provider": "Alibaba Wan",
        "prompt_limit": 20000,
        "fields": [
            _select("resolution", "Разрешение", ["480P", "720P", "1080P"], "720P",
                    "480P — самый дешёвый тариф", ui="segmented"),
            _select("aspect_ratio", "Соотношение сторон",
                    ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"],
                    "adaptive", "adaptive — модель подберёт формат под фото и промпт"),
            _num("duration", "Длительность (с)", default=5, minimum=2, maximum=30, integer=True,
                 hint="2–30 секунд, биллинг Kie.ai — за каждую секунду"),
            _bool("audio", "Звук", True,
                  "Ролик генерируется со звуковой дорожкой (по умолчанию у Kie.ai)"),
        ],
    },
    # ----------------------------------------------------------------- hailuo
    "hailuo/2-3-image-to-video-pro": {
        "name": "Hailuo 2.3 Pro — фото → видео",
        "description": "Одно фото, плавная физика движений",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 30,
        "cost_usd": 0.0,
        "ai_provider": "MiniMax Hailuo",
        "prompt_limit": 5000,
        "fields": [
            _select("duration", "Длительность", ["6", "10"], "6", H_DURATION, ui="segmented"),
            _select("resolution", "Разрешение", ["768P", "1080P"], "768P", H_RESOLUTION, ui="segmented"),
        ],
    },
    "hailuo/02-text-to-video-standard": {
        "name": "Hailuo 02 Standard — текст → видео",
        "description": "Видео из текстового описания, фото не нужно",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 12,
        "cost_usd": 0.0,
        "ai_provider": "MiniMax Hailuo",
        "prompt_limit": 5000,
        "fields": [
            _select("duration", "Длительность", ["6", "10"], "6", H_DURATION, ui="segmented"),
        ],
    },
    # ------------------------------------------------------------------- grok
    "grok-imagine/text-to-video": {
        "name": "Grok Imagine — текст → видео",
        "description": "«Вирусный» ролик из текстового описания, фото не нужно",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 15,
        "cost_usd": 0.0,
        "ai_provider": "Grok Imagine",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["2:3", "3:2", "1:1", "16:9", "9:16"], "9:16", H_AR_VIDEO),
            _select("mode", "Стиль движения", ["fun", "normal", "spicy"], "normal",
                    "fun — игривое, normal — сбалансированное, spicy — интенсивное"),
        ],
    },
    "grok-imagine/image-to-video": {
        "name": "Grok Imagine — фото → видео",
        "description": "Одно фото, динамичные «вирусные» движения",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 15,
        "cost_usd": 0.0,
        "ai_provider": "Grok Imagine",
        "prompt_limit": 5000,
        "fields": [
            _select("mode", "Стиль движения", ["fun", "normal"], "normal",
                    "Для генерации с фото режим spicy недоступен у Kie.ai"),
        ],
    },
    # --------------------------------------------------------------- pixverse
    "pixverse-v6-max/text-to-video": {
        "name": "PixVerse V6 Max — текст → видео",
        "description": "Эффектный ролик из текстового описания",
        "kind": "video",
        "required_photos": 0,
        "price_credits": 24,
        "cost_usd": 0.0,
        "ai_provider": "PixVerse",
        "prompt_limit": 5000,
        "fields": [
            _select("aspect_ratio", "Соотношение сторон",
                    ["16:9", "4:3", "1:1", "3:4", "9:16", "2:3", "3:2", "21:9"], "9:16", H_AR_VIDEO),
            _select("quality", "Разрешение", ["360p", "540p", "720p", "1080p"], "720p", H_RESOLUTION),
            _num("duration", "Длительность (с)", default=5, minimum=1, maximum=15, integer=True,
                 hint="PixVerse V6 Max поддерживает 1–15 секунд"),
            _bool("generate_audio_switch", "Сгенерировать звук", False,
                  "Нативный звук, синхронизированный с видео"),
        ],
    },
    "pixverse-v6-max/image-to-video": {
        "name": "PixVerse V6 Max — фото → видео",
        "description": "Одно фото как первый кадр, эффекты и переходы",
        "kind": "video",
        "required_photos": 1,
        "price_credits": 24,
        "cost_usd": 0.0,
        "ai_provider": "PixVerse",
        "prompt_limit": 5000,
        "fields": [
            _select("quality", "Разрешение", ["360p", "540p", "720p", "1080p"], "720p", H_RESOLUTION),
            _num("duration", "Длительность (с)", default=5, minimum=1, maximum=15, integer=True,
                 hint="PixVerse V6 Max поддерживает 1–15 секунд"),
            _bool("generate_audio_switch", "Сгенерировать звук", False,
                  "Нативный звук, синхронизированный с видео"),
        ],
    },
}


# ---------------------------------------------------------------------------
# Цены: множители от параметров модели
# ---------------------------------------------------------------------------
# База цены — price_credits модели (= цена системного шаблона, админ меняет
# в админке) при ПАРАМЕТРАХ ПО УМОЛЧАНИЮ. Итоговая цена:
#     base * произведение(множители выбранных значений), округление вверх.
#
# Валюта приложения — коины, 1 коин = 1 кредит Kie.ai (kie.ai/pricing,
# 1 кредит = $0.005). Базы ниже = цены Kie в кредитах при опорных параметрах
# (множитель 1.0), по состоянию на 2026-12-05.
#
# ВАЖНО: «from X per second» в сводной таблице kie.ai/pricing — это САМЫЙ
# дешёвый тариф модели (480p и/или ставка при референс-видео), реальный
# биллинг наших сценариев обычно выше. Точный расход всё равно фиксируется
# в recordInfo.creditsConsumed, и бэкенд сверяет баланс пользователя
# с фактом (см. main.py, фоновая задача) — оценка здесь только для UI.
#   - v1-pro: факт списания 30 кредитов за 720p 5с (6 кр/с); 480p = 2.8/6,
#     1080p приближение 1.5;
#   - seedance-2-5: без референс-видео 720p = 63 кр/с (дефолт разрешения
#     у Kie), длительность авто ~5с -> 315; реальная длительность задачи
#     может отличаться — покрывается сверкой creditsConsumed;
#   - seedance-2 / -2-5-flash / -2-fast: точные тарифы не подтверждены,
#     базы от «from» при ~5с — уточнить по первым генерациям;
#   - per-second модели: base = ставка/с x длительность опорного клипа
#     (kling 3.0 turbo 20.2/с x 5с = 101, kling 3.0 / omni 15.1/с x 5с = 76,
#     pixverse 4.8/с x 5с, grok 2.4/с x ~6с = 14.4 -> 15);
#   - per-video модели: base = цена Kie за опорный вариант
#     (kling 2.6 63, wan 2.6 70, wan 2.5 60, hailuo 2.3 30 и 02 12,
#     minimax-h3 4 за 1K; дефолт 2K -> 8);
#   - veo-3-1: у единой модели тариф не выбирается, Kie биллит
#     Lite 30 / Fast 60 / Quality 250-255 за 8с — поставлен Fast 720p = 60.
#
# Формат: PRICE_RULES[model_id][имя_поля][значение_строкой] = множитель.
# Отсутствующее значение = 1.0 (множителя нет).
#
# Источники множителей:
#   - точно: per-second биллинг Kie.ai (длительность линейна: 10с = 2x от 5с);
#   - точно: у Kling 2.6 ровно 8 тарифных опций на kie.ai/pricing =
#     2 (t2v/i2v) x 2 (5с/10с) x 2 (звук) — т.е. 10с x2 и звук x2;
#   - приближение: разрешения/режимы (720p->1080p ~1.5x, std->pro ~1.6x,
#     4K ~4x) — сверяются админом с kie.ai/pricing при необходимости.
PRICE_RULES: dict[str, dict[str, dict[str, float]]] = {
    "minimax-h3/text-to-image": {
        "resolution": {"1K": 1.0, "2K": 2.0, "4K": 4.0},
    },
    "seedream/4.5-text-to-image": {
        "quality": {"high": 2.0},   # high = 4K против basic 2K
    },
    "seedream/4.5-edit": {
        "quality": {"high": 2.0},
    },
    "nano-banana-2": {
        "resolution": {"2K": 2.0, "4K": 4.0},
    },
    # Базы ниже — цены Kie при дефолтном 1K (kie.ai: Pro 35, 2.1 25, Lite 15);
    # множители 2K/4K — оценка x2/x4, сверить с kie.ai/pricing при сомнении
    "nano-banana-pro": {
        "resolution": {"2K": 2.0, "4K": 4.0},
    },
    "nano-banana-2-1": {
        "resolution": {"2K": 2.0, "4K": 4.0},
    },
    "gpt-image-2-text-to-image": {
        "resolution": {"2K": 2.0, "4K": 4.0},
    },
    "seedream/5-pro-image-to-image": {
        "quality": {"high": 2.0},   # high = 2K против basic 1K
    },
    # База 30 = цена 2K (дефолт Kie); 1K — оценка x0.5
    "wan/2-7-image": {
        "resolution": {"1K": 0.5},
    },
    "kling-2.6/text-to-video": {
        "duration": {"5": 1.0, "10": 2.0},
        "sound": {"true": 2.0},
    },
    "kling-2.6/image-to-video": {
        "duration": {"5": 1.0, "10": 2.0},
        "sound": {"true": 2.0},
    },
    "kling/v3-turbo-text-to-video": {
        "duration": {"3": 0.6, "5": 1.0, "10": 2.0, "15": 3.0},
        "resolution": {"720p": 1.0, "1080p": 1.5},
    },
    "kling/v3-turbo-image-to-video": {
        "duration": {"3": 0.6, "5": 1.0, "10": 2.0, "15": 3.0},
        "resolution": {"720p": 1.0, "1080p": 1.5},
    },
    "kling-3.0/video": {
        "mode": {"std": 1.0, "pro": 1.6, "4K": 4.0},
        "duration": {"3": 0.6, "5": 1.0, "10": 2.0, "15": 3.0},
    },
    "kling-3.0-omni/image-to-video": {
        "duration": {"3": 0.6, "5": 1.0, "10": 2.0, "15": 3.0},
        "resolution": {"720p": 1.0, "1080p": 1.5},
    },
    "bytedance/v1-pro-image-to-video": {
        "duration": {"5": 1.0, "10": 2.0},
        "resolution": {"480p": 0.47, "720p": 1.0, "1080p": 1.5},
    },
    "bytedance/v1-pro-text-to-video": {
        "duration": {"5": 1.0, "10": 2.0},
        "resolution": {"480p": 0.47, "720p": 1.0, "1080p": 1.5},
    },
    "wan/2-6-text-to-video": {
        "duration": {"5": 1.0, "10": 2.0, "15": 3.0},
        "resolution": {"720p": 1.0, "1080p": 1.5},
    },
    "wan/2-6-image-to-video": {
        "duration": {"5": 1.0, "10": 2.0, "15": 3.0},
        "resolution": {"720p": 1.0, "1080p": 1.5},
    },
    "wan/2-5-image-to-video": {
        "duration": {"5": 1.0, "10": 2.0},
        "resolution": {"720p": 1.0, "1080p": 1.5},
    },
    # per-second биллинг: множитель = длительность / 5 (дефолт).
    # wan/3-0: 8/16/32 кр/с — база 720P; prime: 12.2/25.2/50.4 — база 720P.
    "wan/3-0-video": {
        "duration": {str(n): round(n / 5, 3) for n in range(2, 31)},
        "resolution": {"480P": 0.5, "1080P": 2.0},
    },
    "wan/3-0-video-prime": {
        "duration": {str(n): round(n / 5, 3) for n in range(2, 31)},
        "resolution": {"480P": 0.484, "1080P": 2.0},
    },
    "hailuo/2-3-image-to-video-pro": {
        "duration": {"6": 1.0, "10": 1.67},
        "resolution": {"768P": 1.0, "1080P": 1.5},
    },
    "hailuo/02-text-to-video-standard": {
        "duration": {"6": 1.0, "10": 1.67},
    },
    "pixverse-v6-max/text-to-video": {
        # per-second биллинг: множитель = длительность / 5 (дефолт)
        "duration": {str(n): round(n / 5, 3) for n in range(1, 16)},
        "quality": {"360p": 0.7, "540p": 0.85, "720p": 1.0, "1080p": 1.5},
    },
    "pixverse-v6-max/image-to-video": {
        "duration": {str(n): round(n / 5, 3) for n in range(1, 16)},
        "quality": {"360p": 0.7, "540p": 0.85, "720p": 1.0, "1080p": 1.5},
    },
    # Модели без зависимости цены от параметров (фиксированная цена):
    # bytedance/seedance-2-5-flash, -2-5, -2, -2-fast (полей нет),
    # veo-3-1 (только aspect_ratio, цена не зависит),
    # grok-imagine/* (режим движения цену не меняет).
}


def compute_price(model_id: str, params: dict[str, Any] | None, base: int) -> int:
    """
    Цена генерации в кредитах: base (цена системного шаблона при параметрах
    по умолчанию) * произведение множителей выбранных параметров.
    Округление вверх, минимум 1. Неизвестным значениям соответствует
    множитель 1.0 — цена просто не меняется.
    """
    rules = PRICE_RULES.get(model_id) or {}
    factor = 1.0
    for field_name, values in rules.items():
        value = (params or {}).get(field_name)
        if value is None:
            continue
        key = str(value).lower() if isinstance(value, bool) else str(value)
        factor *= float(values.get(key, 1.0))
    return max(1, math.ceil(base * factor))


def validate_model_params(model_id: str, raw: Any) -> dict[str, Any]:
    """
    Приводит присланные клиентом параметры к схеме модели.


    - неизвестные поля молча отбрасываются (клиент может отставать от схемы);
    - пустые значения (None, '') пропускаются — поле просто не уходит в Kie.ai;
    - тип приводится: select строго из options, boolean — из bool/'true'/'false'/1/0,
      number — число с проверкой min/max (и округлением до int при integer);
    - текст обрезается по char_limit.

    Ошибка валидации -> ValueError с сообщением для клиента (эндпоинт
    превращает её в 400). Возвращает dict готовых параметров для input.
    """
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("model_params должен быть JSON-объектом")

    info = DIRECT_AI_MODELS.get(model_id)
    if info is None:
        raise ValueError("Эта модель недоступна для прямого использования")

    fields = {f["name"]: f for f in info.get("fields", [])}
    out: dict[str, Any] = {}

    for key, value in raw.items():
        field = fields.get(key)
        if field is None or value is None or value == "":
            continue  # неизвестное или пустое — не отправляем
        ftype = field.get("type")

        if ftype == "select":
            sval = str(value)
            if sval not in (field.get("options") or []):
                raise ValueError(
                    f"Недопустимое значение «{sval}» для поля «{field.get('label', key)}»"
                )
            out[key] = sval

        elif ftype == "boolean":
            if isinstance(value, bool):
                out[key] = value
            elif isinstance(value, (int, float)) and value in (0, 1):
                out[key] = bool(value)
            elif isinstance(value, str) and value.lower() in ("true", "false"):
                out[key] = value.lower() == "true"
            else:
                raise ValueError(f"Поле «{field.get('label', key)}» должно быть true/false")

        elif ftype == "number":
            if isinstance(value, bool):  # bool — подкласс int, отсекаем явно
                raise ValueError(f"Поле «{field.get('label', key)}» должно быть числом")
            try:
                num = float(value)
            except (TypeError, ValueError):
                raise ValueError(f"Поле «{field.get('label', key)}» должно быть числом") from None
            if num != num or num in (float("inf"), float("-inf")):
                raise ValueError(f"Поле «{field.get('label', key)}» должно быть числом")
            if field.get("integer"):
                num = int(num)
            if field.get("min") is not None and num < field["min"]:
                raise ValueError(
                    f"Поле «{field.get('label', key)}»: минимум {field['min']}"
                )
            if field.get("max") is not None and num > field["max"]:
                raise ValueError(
                    f"Поле «{field.get('label', key)}»: максимум {field['max']}"
                )
            out[key] = num

        else:  # text
            sval = str(value)
            limit = field.get("char_limit")
            if limit and len(sval) > limit:
                raise ValueError(
                    f"Поле «{field.get('label', key)}»: максимум {limit} символов"
                )
            out[key] = sval

    return out


# ---------------------------------------------------------------------------
# Чат: текстовые модели (вкладка «Чат» на фронтенде)
# ---------------------------------------------------------------------------
# Синхронный OpenAI Responses-совместимый эндпоинт POST /codex/v1/responses
# (docs.kie.ai/market/chat/*). Биллинг по токенам, поэтому фиксированной
# цены нет: Kie возвращает credits_consumed за запрос, ровно его списываем.
# Цены — $ за 1M токенов (вход/выход), kie.ai/market/openai, 2026-12.
CHAT_MODELS: dict[str, dict[str, Any]] = {
    "gpt-6-2-astra": {
        "name": "ChatGPT 6.2 Astra",
        "description": "Флагман OpenAI: сложные задачи, код, анализ документов. 1M контекст",
        "price_in": 2.4,    # $ за 1M input-токенов
        "price_out": 12.0,  # $ за 1M output-токенов
    },
}
