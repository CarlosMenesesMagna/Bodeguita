# syntax=docker/dockerfile:1

# --- Etapa 1: Build estático optimizado ---
FROM golang:1.23-alpine AS builder

WORKDIR /src

RUN apk add --no-cache ca-certificates git

COPY go.mod go.sum* ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
    go build -trimpath -ldflags="-s -w" -o /out/bodegafit-api ./cmd/api

# --- Etapa 2: Runtime mínimo Distroless (non-root) ---
FROM gcr.io/distroless/static-debian12:nonroot

WORKDIR /app

COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=builder /out/bodegafit-api /app/bodegafit-api
COPY --from=builder /src/migrations /app/migrations

# Cloud Run inyecta PORT dinámicamente (por defecto 8080)
ENV PORT=8080
EXPOSE 8080

USER nonroot:nonroot
ENTRYPOINT ["/app/bodegafit-api"]
