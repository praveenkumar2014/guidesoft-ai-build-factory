{
  "id": "gs-lms-academy",
  "lang": "typescript",
  "build": {
    "docker": {
      "bundle_source": true
    }
  },
  "global_cors": {
    "allow_origins_without_credentials": ["*"],
    "allow_origins_with_credentials": [
      "http://localhost:4102",
      "http://localhost:5173"
    ]
  }
}
