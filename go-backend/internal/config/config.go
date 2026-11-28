package config

import (
	"fmt"
	"net/url"
	"os"
	"strings"
)

type Config struct {
	Port               string
	Env                string
	DatabaseDSN        string
	JWTSecret          string
	WhatsAppBotAPIKey  string
	CORSAllowedOrigins []string
}

func Load() (*Config, error) {
	port := getEnv("PORT", "8080")
	env := getEnv("ENV", "development")

	jwtSecret := os.Getenv("JWT_SECRET")
	if len(jwtSecret) < 16 {
		return nil, fmt.Errorf("JWT_SECRET must be set and at least 16 characters")
	}

	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		// Construcción automática para Google Cloud SQL vía Unix Socket en Cloud Run
		instance := os.Getenv("INSTANCE_CONNECTION_NAME")
		dbUser := os.Getenv("DB_USER")
		dbPass := os.Getenv("DB_PASS")
		dbName := os.Getenv("DB_NAME")
		if instance != "" && dbUser != "" && dbName != "" {
			dsn = fmt.Sprintf(
				"postgres://%s:%s@/%s?host=/cloudsql/%s&sslmode=disable",
				url.QueryEscape(dbUser),
				url.QueryEscape(dbPass),
				url.PathEscape(dbName),
				instance,
			)
		}
	}
	if dsn == "" {
		return nil, fmt.Errorf("DATABASE_URL or Cloud SQL INSTANCE_CONNECTION_NAME must be configured")
	}

	rawOrigins := getEnv("CORS_ALLOWED_ORIGINS", "http://localhost:3000")
	origins := make([]string, 0)
	for _, o := range strings.Split(rawOrigins, ",") {
		if trimmed := strings.TrimSpace(o); trimmed != "" {
			origins = append(origins, trimmed)
		}
	}

	return &Config{
		Port:               port,
		Env:                env,
		DatabaseDSN:        dsn,
		JWTSecret:          jwtSecret,
		WhatsAppBotAPIKey:  os.Getenv("WHATSAPP_BOT_API_KEY"),
		CORSAllowedOrigins: origins,
	}, nil
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
