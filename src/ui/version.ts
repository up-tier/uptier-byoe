/**
 * The version shown in the header. It comes from package.json at build
 * time (vite.config.ts defines import.meta.env.VITE_APP_VERSION), so the
 * displayed version can never drift from the released version again. It is
 * deliberately not hard-coded here. Outside a Vite build (for example in
 * unit tests) it falls back to 'dev'.
 */
export const APP_VERSION: string =
  import.meta.env.VITE_APP_VERSION && import.meta.env.VITE_APP_VERSION.length > 0
    ? import.meta.env.VITE_APP_VERSION
    : 'dev';
