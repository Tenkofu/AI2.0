/**
 * modelCatalog.ts — каталог «провайдер → модель» для формы шаблонов.
 *
 * Все модели работают через единый Jobs API Kie.ai (POST /api/v1/jobs/createTask),
 * ID сверены с docs.kie.ai (раздел Video Models). Формат input под каждую группу
 * моделей собирает бэкенд (_build_kie_input в ai_service.py): Seedance 2.x —
 * reference_image_urls / reference_video_urls; Hailuo 2.3, ByteDance V1, Wan 2.5 —
 * одиночное image_url; остальные — массив image_urls. При добавлении новой модели
 * сверьте поле фото с её страницей документации и при необходимости расширьте
 * _build_kie_input.
 */

export interface CatalogModel {
  /** Точный ID модели для POST /jobs/createTask */
  id: string
  label: string
  hint: string
}

export interface CatalogProvider {
  key: string
  /** Название в списке провайдеров */
  name: string
  /** Подставляется в поле «Название ИИ (провайдера)» (идёт в логи/финансы) */
  aiProviderName: string
  models: CatalogModel[]
}

/** Значение пункта «Другая — ввести ID вручную» */
export const CUSTOM_PROVIDER = '__custom__'

export const MODEL_CATALOG: CatalogProvider[] = [
  {
    key: 'kling',
    name: 'Kling (Kuaishou)',
    aiProviderName: 'Kling',
    models: [
      {
        id: 'kling-2.6/image-to-video',
        label: 'Kling 2.6 — фото → видео (по умолчанию)',
        hint: 'Одно фото: персонаж или объект «оживает» по промпту. Пустое поле модели = эта модель.',
      },
      {
        id: 'kling/v3-turbo-image-to-video',
        label: 'Kling V3 Turbo — фото → видео',
        hint: 'Быстрее и дешевле Kling 2.6, одно фото.',
      },
      {
        id: 'kling-3.0/video',
        label: 'Kling 3.0 — 1–3 фото (элементы сцены)',
        hint: 'До 3 фото: именованные элементы (человек, машина...) в одном видео.',
      },
      {
        id: 'kling-3.0-omni/image-to-video',
        label: 'Kling 3.0 Omni — фото → видео',
        hint: 'Мультимодальная Omni: одно фото как первый кадр.',
      },
      {
        id: 'kling-4.0/flash-reference-to-video',
        label: 'Kling 4.0 Flash — референсы → видео',
        hint: 'Фото как референс персонажа/сцены, который нужно сохранить в видео.',
      },
      {
        id: 'kling-2.6/motion-control',
        label: 'Kling 2.6 — Motion Control (по референс-видео)',
        hint: 'Повторяет движение из референс-видео тренда. Нужен загруженный референс.',
      },
    ],
  },
  {
    key: 'bytedance',
    name: 'ByteDance (Seedance)',
    aiProviderName: 'ByteDance Seedance',
    models: [
      {
        id: 'bytedance/seedance-2-5-flash',
        label: 'Seedance 2.5 Flash — фото + видео-референс',
        hint: 'Быстрая и дешёвая. Умеет повторять референс-видео тренда.',
      },
      {
        id: 'bytedance/seedance-2-5',
        label: 'Seedance 2.5',
        hint: 'Полновесная Seedance 2.5: фото- и видео-референсы, качество выше Flash.',
      },
      {
        id: 'bytedance/seedance-2',
        label: 'Seedance 2.0',
        hint: 'Мультимодальные референсы: фото, видео, аудио.',
      },
      {
        id: 'bytedance/seedance-2-fast',
        label: 'Seedance 2.0 Fast',
        hint: 'Ускоренная версия Seedance 2.0.',
      },
      {
        id: 'bytedance/v1-pro-image-to-video',
        label: 'Seedance V1 Pro — фото → видео',
        hint: 'Классическая Seedance: одно фото оживает по промпту.',
      },
    ],
  },
  {
    key: 'google',
    name: 'Google (Veo)',
    aiProviderName: 'Google Veo',
    models: [
      {
        id: 'veo-3-1',
        label: 'Veo 3.1 — фото → видео (со звуком)',
        hint: 'Сама придумывает и генерирует звук по сцене. Вертикальный формат 9:16.',
      },
    ],
  },
  {
    key: 'wan',
    name: 'Wan (Alibaba)',
    aiProviderName: 'Alibaba Wan',
    models: [
      {
        id: 'wan/2-6-image-to-video',
        label: 'Wan 2.6 — фото → видео',
        hint: 'Одно фото, хорошо держит лицо и текст на экране.',
      },
      {
        id: 'wan/2-5-image-to-video',
        label: 'Wan 2.5 — фото → видео',
        hint: 'Одно фото, дешёвая альтернатива Kling.',
      },
    ],
  },
  {
    key: 'hailuo',
    name: 'Hailuo (MiniMax)',
    aiProviderName: 'MiniMax Hailuo',
    models: [
      {
        id: 'hailuo/2-3-image-to-video-pro',
        label: 'Hailuo 2.3 Pro — фото → видео',
        hint: 'Одно фото, плавная физика движений.',
      },
    ],
  },
  {
    key: 'grok',
    name: 'Grok Imagine',
    aiProviderName: 'Grok Imagine',
    models: [
      {
        id: 'grok-imagine/image-to-video',
        label: 'Grok Imagine — фото → видео',
        hint: 'Одно фото, динамичные «вирусные» движения.',
      },
    ],
  },
  {
    key: 'pixverse',
    name: 'PixVerse',
    aiProviderName: 'PixVerse',
    models: [
      {
        id: 'pixverse-v6-max/image-to-video',
        label: 'PixVerse V6 Max — фото → видео',
        hint: 'Одно фото как первый кадр, эффекты и переходы.',
      },
    ],
  },
]

/** Провайдер, в каталоге которого есть этот ID модели (null — нет) */
export function providerForModel(modelId: string): CatalogProvider | null {
  const id = (modelId ?? '').trim()
  if (!id) return null
  return MODEL_CATALOG.find((p) => p.models.some((m) => m.id === id)) ?? null
}
