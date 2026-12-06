/**
 * modelCatalog.ts — каталог «провайдер → модель» для формы шаблонов.
 *
 * Все модели работают через единый Jobs API Kie.ai (POST /api/v1/jobs/createTask),
 * ID сверены с docs.kie.ai (разделы Video Models и Image Models). Формат input под
 * каждую группу моделей собирает бэкенд (_build_kie_input в ai_service.py):
 * Seedance 2.x — reference_image_urls / reference_video_urls; Hailuo 2.3,
 * ByteDance V1, Wan 2.5 — одиночное image_url; text-to-video и text-to-image
 * модели работают без фото (только prompt); остальные — массив image_urls.
 * При добавлении новой модели сверьте поле фото с её страницей документации
 * и при необходимости расширьте _build_kie_input.
 */

export interface CatalogModel {
  /** Точный ID модели для POST /jobs/createTask */
  id: string
  label: string
  hint: string
  /** 'video' — ролик, 'image' — картинка (text-to-image модели) */
  kind: 'video' | 'image'
  /** Сколько фото принимает модель; 0 — работает только по тексту (промпт) */
  maxPhotos: number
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
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'kling-2.6/text-to-video',
        label: 'Kling 2.6 — текст → видео',
        hint: 'Без фото: ролик генерируется только по описанию.',
        kind: 'video',
        maxPhotos: 0,
      },
      {
        id: 'kling/v3-turbo-image-to-video',
        label: 'Kling V3 Turbo — фото → видео',
        hint: 'Быстрее и дешевле Kling 2.6, одно фото.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'kling/v3-turbo-text-to-video',
        label: 'Kling V3 Turbo — текст → видео',
        hint: 'Быстрая генерация ролика из текстового описания, без фото.',
        kind: 'video',
        maxPhotos: 0,
      },
      {
        id: 'kling-3.0/video',
        label: 'Kling 3.0 — 1–3 фото (элементы сцены)',
        hint: 'До 3 фото: именованные элементы (человек, машина...) в одном видео.',
        kind: 'video',
        maxPhotos: 3,
      },
      {
        id: 'kling-3.0-omni/image-to-video',
        label: 'Kling 3.0 Omni — фото → видео',
        hint: 'Мультимодальная Omni: одно фото как первый кадр.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'kling-4.0/flash-reference-to-video',
        label: 'Kling 4.0 Flash — референсы → видео',
        hint: 'Фото как референс персонажа/сцены, который нужно сохранить в видео.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'kling-2.6/motion-control',
        label: 'Kling 2.6 — Motion Control (по референс-видео)',
        hint: 'Повторяет движение из референс-видео тренда. Нужен загруженный референс.',
        kind: 'video',
        maxPhotos: 1,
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
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'bytedance/seedance-2-5',
        label: 'Seedance 2.5',
        hint: 'Полновесная Seedance 2.5: фото- и видео-референсы, качество выше Flash.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'bytedance/seedance-2',
        label: 'Seedance 2.0',
        hint: 'Мультимодальные референсы: фото, видео, аудио.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'bytedance/seedance-2-fast',
        label: 'Seedance 2.0 Fast',
        hint: 'Ускоренная версия Seedance 2.0.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'bytedance/v1-pro-image-to-video',
        label: 'Seedance V1 Pro — фото → видео',
        hint: 'Классическая Seedance: одно фото оживает по промпту.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'bytedance/v1-pro-text-to-video',
        label: 'Seedance V1 Pro — текст → видео',
        hint: 'Ролик из текстового описания, фото не нужно.',
        kind: 'video',
        maxPhotos: 0,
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
        kind: 'video',
        maxPhotos: 1,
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
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'wan/2-6-text-to-video',
        label: 'Wan 2.6 — текст → видео',
        hint: 'Ролик из текстового описания, фото не нужно.',
        kind: 'video',
        maxPhotos: 0,
      },
      {
        id: 'wan/2-5-image-to-video',
        label: 'Wan 2.5 — фото → видео',
        hint: 'Одно фото, дешёвая альтернатива Kling.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'wan/3-0-video',
        label: 'Wan 3.0 — фото → видео (первый кадр)',
        hint: 'До 30 секунд со звуком; работает и без фото — только по тексту. Фото становится первым кадром.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'wan/3-0-video-prime',
        label: 'Wan 3.0 Prime — фото → видео',
        hint: 'Старшая версия Wan 3.0: качество выше, фото как первый кадр или референсы.',
        kind: 'video',
        maxPhotos: 1,
      },
    ],
  },
  {
    key: 'hailuo',
    name: 'Hailuo / MiniMax',
    aiProviderName: 'MiniMax Hailuo',
    models: [
      {
        id: 'hailuo/2-3-image-to-video-pro',
        label: 'Hailuo 2.3 Pro — фото → видео',
        hint: 'Одно фото, плавная физика движений.',
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'hailuo/02-text-to-video-standard',
        label: 'Hailuo 02 Standard — текст → видео',
        hint: 'Видео из текстового описания, фото не нужно.',
        kind: 'video',
        maxPhotos: 0,
      },
      {
        id: 'minimax-h3/text-to-image',
        label: 'MiniMax H3 — текст → картинка',
        hint: 'Генерирует изображение по описанию. Клиент вводит свой промпт.',
        kind: 'image',
        maxPhotos: 0,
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
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'grok-imagine/text-to-video',
        label: 'Grok Imagine — текст → видео',
        hint: '«Вирусный» ролик из текстового описания, фото не нужно.',
        kind: 'video',
        maxPhotos: 0,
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
        kind: 'video',
        maxPhotos: 1,
      },
      {
        id: 'pixverse-v6-max/text-to-video',
        label: 'PixVerse V6 Max — текст → видео',
        hint: 'Эффектный ролик из текстового описания, фото не нужно.',
        kind: 'video',
        maxPhotos: 0,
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

/** Модель каталога по точному ID (null — нет в каталоге) */
export function findCatalogModel(modelId: string): CatalogModel | null {
  const id = (modelId ?? '').trim()
  if (!id) return null
  for (const p of MODEL_CATALOG) {
    const m = p.models.find((mm) => mm.id === id)
    if (m) return m
  }
  return null
}

/**
 * Информация о модели даже если её нет в каталоге (произвольный ID из
 * «Другая — ввести ID вручную»): kind и лимит фото выводим из самого ID
 * по соглашению имён Kie.ai (.../text-to-image, .../text-to-video),
 * незнакомые ID считаем фото-видео моделями с одним фото.
 */
export function resolveModelInfo(modelId: string): CatalogModel {
  const id = (modelId ?? '').trim()
  const found = findCatalogModel(id)
  if (found) return found
  const lower = id.toLowerCase()
  if (lower.includes('text-to-image')) {
    return { id, label: id, hint: '', kind: 'image', maxPhotos: 0 }
  }
  if (lower.includes('text-to-video')) {
    return { id, label: id, hint: '', kind: 'video', maxPhotos: 0 }
  }
  return { id, label: id, hint: '', kind: 'video', maxPhotos: 1 }
}
