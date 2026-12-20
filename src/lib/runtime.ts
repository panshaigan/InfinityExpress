/** Demo is a separate Vite build; ordinary browser previews retain desktop behavior. */
export const isBrowserDemo = import.meta.env.MODE === 'demo'

export const editsSourceCatalog = import.meta.env.DEV && import.meta.env.MODE === 'development'

export const DESKTOP_ONLY_TIP = 'Available in the desktop app'
export const DESKTOP_DOWNLOAD_URL = 'https://github.com/panshaigan/InfinityExpress/releases/latest'
