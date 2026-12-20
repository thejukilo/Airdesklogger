/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  /**
   * Google Maps JS API key used for address autocomplete on sign-up and the
   * profile page. Optional: when unset, autocomplete is disabled and the
   * address fields are plain text inputs. Restrict the key by HTTP referer
   * and API in the Google Cloud console.
   */
  readonly VITE_GOOGLE_MAPS_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
