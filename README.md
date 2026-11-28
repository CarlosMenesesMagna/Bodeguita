# 📦 Inventario Web — La Bodeguita de la Melivilu

Aplicación web para el control de inventario, productos y registro de ventas de **La Bodeguita de la Melivilu**, diseñada para centralizar el stock en tiempo real tanto para venta presencial en feria libre como para pedidos online.

## 🚀 Funcionalidades principales
- **Gestión de catálogo:** Creación, edición y actualización de productos (snacks saludables, alfajores, accesorios, entre otros).
- **Control de stock unificado:** Seguimiento en tiempo real de unidades disponibles para evitar quiebres de stock entre canales de venta.
- **Registro de movimientos y ventas:** Descuento automático de inventario y trazabilidad básica de operaciones.
- **Acceso multi-dispositivo:** Interfaz responsiva pensada para operar tanto desde escritorio como desde dispositivos móviles en terreno.

## 🛠️ Stack Tecnológico
- **Frontend:** Aplicación web generada con React / Vite (prototipada en Google AI Studio).
- **Base de datos:** Firebase Firestore (persistencia en tiempo real).
- **Infraestructura / Despliegue:** Google Cloud Run (`us-east1`).

## 🔌 Próximas integraciones (Roadmap)
- [ ] Integración con bot de WhatsApp (webhook / servicio en Go) conectado a Firestore para consultas de stock y armado de pedidos online.
- [ ] Reportes resumidos de ventas por jornada y canal.

## ⚙️ Configuración local (respaldo)
1. Clonar el repositorio:
   ```bash
   git clone <URL_DE_TU_REPO>
   cd <NOMBRE_CARPETA>

   Instalar dependencias:

Bash
npm install
Configurar las variables de entorno de Firebase (.env) y levantar el servidor de desarrollo:

Bash
npm run dev

Si quieres que ajuste alguna sección del `README.md` (por ejemplo, si ya tiene módulo de armado de packs por sabores
