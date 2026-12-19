/** @type {import('tailwindcss').Config} */
/*
 * Flight-strip palette, shared with Airdeck Manager (airdeck-main,
 * tailwind.config.ts + src/app/globals.css). Values are copied, not
 * approximated, so the two apps read as one product:
 *   paper #f6f4ee, surface #fdfcf9, ink #0e1a2b, chart blue #24548f,
 *   signal orange #cc4b1e (one primary action per screen), hairlines
 *   instead of shadows, IBM Plex Sans / Mono.
 *
 * The stock Tailwind scales the pages already use (slate, blue, sky,
 * emerald, rose, red, amber) are remapped onto the same palette, exactly
 * as Manager does, so existing class names pick up the system.
 */
const slate = {
  50: "#f6f4ee", 100: "#efece4", 200: "#e3dfd4", 300: "#cfc9bb",
  400: "#8f949c", 500: "#687080", 600: "#4a5465", 700: "#364152",
  800: "#1f2a3a", 900: "#0e1a2b", 950: "#0c1522",
};
const blue = {
  50: "#eef3f9", 100: "#e1e9f4", 200: "#c3d3e9", 300: "#9bb6da",
  400: "#6a91c4", 500: "#3f6ea9", 600: "#24548f", 700: "#1d4677",
  800: "#1a3a61", 900: "#172f4e", 950: "#0f1e33",
};
// Status scales built around Manager's --success / --warning / --danger
// tokens (600 = the token, 100 = its -bg tint).
const green = {
  50: "#eef7f1", 100: "#dff0e6", 200: "#b5dcc4", 300: "#86c3a0",
  400: "#4fa476", 500: "#2e8b5c", 600: "#1f7a4d", 700: "#1a6640",
  800: "#165234", 900: "#12432b", 950: "#0a2618",
};
const red = {
  50: "#fcf1f1", 100: "#f8dfe0", 200: "#eebcbf", 300: "#e08f94",
  400: "#cf5c63", 500: "#c23a42", 600: "#b4232c", 700: "#961d25",
  800: "#7c1a20", 900: "#66181d", 950: "#380a0d",
};
const amber = {
  50: "#fcf6e8", 100: "#f8ecd2", 200: "#eed6a4", 300: "#e2bb6e",
  400: "#d19b3c", 500: "#b0761c", 600: "#8a5608", 700: "#744707",
  800: "#5e3a09", 900: "#4d300b", 950: "#2c1a03",
};

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', "system-ui", "-apple-system", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "SFMono-Regular", "monospace"],
        // Brand wordmark only (brand kit: Archivo ExtraBold + Regular suffix).
        archivo: ["Archivo", "ui-sans-serif", "system-ui", "sans-serif"],
      },
      colors: {
        slate, gray: slate,
        blue, sky: blue, brand: blue,
        green, emerald: green,
        red, rose: red,
        amber, yellow: amber, orange: amber,
        // Semantic tokens (same values as Manager's CSS variables).
        ink: { DEFAULT: "#0e1a2b", 2: "#4a5465", 3: "#687080" },
        paper: { DEFAULT: "#f6f4ee", 2: "#efece4" },
        surface: "#fdfcf9",
        rule: { DEFAULT: "#dcd7ca", light: "#e8e4da" },
        line: { DEFAULT: "#d3cdbf", strong: "#a8a295" },
        accent: { DEFAULT: "#24548f", strong: "#1a3f6d", bg: "#e1e9f4" },
        signal: { DEFAULT: "#cc4b1e", strong: "#b53f18", bg: "#fbe6dd" },
        night: { DEFAULT: "#0c1522", 2: "#16233a" },
      },
      // Hairlines, not shadows. Floating layers (menus, dialogs) get the one
      // flat offset shadow Manager uses for popovers.
      boxShadow: {
        card: "none",
        sm: "none",
        DEFAULT: "none",
        md: "none",
        lg: "4px 4px 0 rgba(14,26,43,0.12)",
        xl: "4px 4px 0 rgba(14,26,43,0.12)",
        pop: "4px 4px 0 rgba(14,26,43,0.12)",
      },
      borderRadius: {
        xl: "8px",
        "2xl": "10px",
      },
    },
  },
  plugins: [],
};
