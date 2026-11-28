package auth

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

type contextKey string

const UserContextKey contextKey = "auth_user"
const SessionCookieName = "bodegafit_session"

type Claims struct {
	UserID   uuid.UUID `json:"uid"`
	Email    string    `json:"email"`
	FullName string    `json:"full_name"`
	Role     string    `json:"role"`
	jwt.RegisteredClaims
}

type Manager struct {
	secret    []byte
	botAPIKey string
	isProd    bool
}

func NewManager(secret string, botAPIKey string, isProd bool) *Manager {
	return &Manager{
		secret:    []byte(secret),
		botAPIKey: botAPIKey,
		isProd:    isProd,
	}
}

func HashPassword(password string) (string, error) {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), 12)
	if err != nil {
		return "", err
	}
	return string(hash), nil
}

func VerifyPassword(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

func (m *Manager) IssueToken(uid uuid.UUID, email, fullName, role string, durationHours int) (string, error) {
	if durationHours <= 0 {
		durationHours = 12
	}
	now := time.Now()
	claims := Claims{
		UserID:   uid,
		Email:    email,
		FullName: fullName,
		Role:     role,
		RegisteredClaims: jwt.RegisteredClaims{
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Duration(durationHours) * time.Hour)),
			Issuer:    "bodegafit-api",
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(m.secret)
}

func (m *Manager) ParseToken(tokenStr string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenStr, &Claims{}, func(t *jwt.Token) (any, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return m.secret, nil
	})
	if err != nil {
		return nil, err
	}
	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, errors.New("invalid token")
	}
	return claims, nil
}

func (m *Manager) SetSessionCookie(w http.ResponseWriter, token string, durationHours int) {
	if durationHours <= 0 {
		durationHours = 12
	}
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   m.isProd,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int((time.Duration(durationHours) * time.Hour).Seconds()),
	})
}

func (m *Manager) ClearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   m.isProd,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
}

func (m *Manager) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var rawToken string
		if authHeader := r.Header.Get("Authorization"); strings.HasPrefix(authHeader, "Bearer ") {
			rawToken = strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
		} else if c, err := r.Cookie(SessionCookieName); err == nil {
			rawToken = c.Value
		}

		if rawToken == "" {
			http.Error(w, `{"error":"no autorizado"}`, http.StatusUnauthorized)
			return
		}

		claims, err := m.ParseToken(rawToken)
		if err != nil {
			http.Error(w, `{"error":"sesión expirada o inválida"}`, http.StatusUnauthorized)
			return
		}

		ctx := context.WithValue(r.Context(), UserContextKey, claims)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (m *Manager) RequireBotOrAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		botKey := r.Header.Get("X-Bot-Api-Key")
		if m.botAPIKey != "" && botKey != "" &&
			subtle.ConstantTimeCompare([]byte(botKey), []byte(m.botAPIKey)) == 1 {
			next.ServeHTTP(w, r)
			return
		}
		m.RequireAuth(next).ServeHTTP(w, r)
	})
}

func UserFromContext(ctx context.Context) *Claims {
	c, _ := ctx.Value(UserContextKey).(*Claims)
	return c
}
