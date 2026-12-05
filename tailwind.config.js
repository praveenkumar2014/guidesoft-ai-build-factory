export default {
  darkMode: "class",
  content: ["./frontend/index.html", "./frontend/src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        factory: {
          bg: "#070b14",
          panel: "#0d1322",
          elevated: "#131c31",
          border: "#1f2b45"
        }
      }
    }
  },
  plugins: []
};
