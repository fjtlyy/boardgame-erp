import type { MetadataRoute } from 'next'

import { PWA_MANIFEST } from '@/lib/voice-assistant'

/** PWA manifest：手机可安装到桌面（需 HTTPS 或 localhost） */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: PWA_MANIFEST.name,
    short_name: PWA_MANIFEST.short_name,
    description: PWA_MANIFEST.description,
    start_url: PWA_MANIFEST.start_url,
    scope: PWA_MANIFEST.scope,
    display: PWA_MANIFEST.display,
    orientation: PWA_MANIFEST.orientation,
    lang: PWA_MANIFEST.lang,
    background_color: PWA_MANIFEST.background_color,
    theme_color: PWA_MANIFEST.theme_color,
    icons: PWA_MANIFEST.icons.map((i) => ({ ...i })),
  }
}
