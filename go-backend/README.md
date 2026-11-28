# BodegaFit — Backend en Go + Docker + Google Cloud SQL

API REST transaccional en Go (`chi` + `pgx/v5`) diseñada para administrar un inventario único multicanal:
1. **Canal Online + Bot WhatsApp con IA:** Reservas temporales ACID (`pendiente_pago`), confirmación de comprobantes (`pagado`), cálculo dinámico de packs y despacho a regiones de Chile.
2. **Canal Feria Libre (Colina):** Carga de mercadería hacia `stock_en_feria` y **Cierre por Conteo Inverso** (ingresar solo el sobrante para calcular ventas y reintegrar el saldo).

## 1. Probar en Local con Docker Compose

```bash
cd go-backend
cp .env.example .env
docker compose up --build
```

Esto levanta:
- `postgres:16-alpine` en puerto `5432` aplicando automáticamente `migrations/001_init.sql`.
- `bodegafit-api` en puerto `8080`.

## 2. Arquitectura en Google Cloud (Bajo Costo)

- **Compute:** **Google Cloud Run** (escala a cero cuando no hay uso; en el nivel gratuito cubre la operación mensual de una PYME).
- **Base de Datos:** **Cloud SQL para PostgreSQL** (`db-f1-micro` / Developer Edition) conectada nativamente vía **Cloud SQL Auth Proxy Unix Socket** (`/cloudsql/PROYECTO:REGION:INSTANCIA`).
- **Secretos:** **Secret Manager** para `JWT_SECRET`, `DB_PASS` y `WHATSAPP_BOT_API_KEY`.
- **Contenedores:** **Artifact Registry**.

### Comandos de Despliegue a Cloud Run

```bash
# 1. Compilar y subir imagen a Artifact Registry
gcloud builds submit --tag southamerica-west1-docker.pkg.dev/TU_PROYECTO/bodegafit/api:latest

# 2. Desplegar en Cloud Run conectado a Cloud SQL
gcloud run deploy bodegafit-api \
  --image southamerica-west1-docker.pkg.dev/TU_PROYECTO/bodegafit/api:latest \
  --region southamerica-west1 \
  --platform managed \
  --add-cloudsql-instances TU_PROYECTO:southamerica-west1:bodegafit-pg \
  --set-env-vars "ENV=production,INSTANCE_CONNECTION_NAME=TU_PROYECTO:southamerica-west1:bodegafit-pg,DB_USER=bodegafit_app,DB_NAME=bodegafit" \
  --set-secrets "DB_PASS=bodegafit-db-pass:latest,JWT_SECRET=bodegafit-jwt:latest,WHATSAPP_BOT_API_KEY=bodegafit-bot-key:latest" \
  --allow-unauthenticated
```
