/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: [
    "./frontend/index.html",
    "./frontend/src/**/*.{ts,tsx}"
  ],
  theme: {
    extend: {
      colors: {
        gs: {
          bg: "var(--gs-bg)",
          surface: "var(--gs-surface)",
          muted: "var(--gs-surface-muted)",
          border: "var(--gs-border)",
          text: "var(--gs-text)",
          subtle: "var(--gs-text-muted)",
          primary: "var(--gs-primary)",
          "primary-hover": "var(--gs-primary-hover)",
          accent: "var(--gs-accent)",
          success: "var(--gs-success)",
          warning: "var(--gs-warning)",
          danger: "var(--gs-danger)"
        }
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"]
      }
    }
  },
  plugins: []
};
