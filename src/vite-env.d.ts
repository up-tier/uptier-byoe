/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** App version from package.json, defined at build time in vite.config.ts. */
  readonly VITE_APP_VERSION: string;
}
