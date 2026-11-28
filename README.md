# 📦 La Bodeguita de la Melivilu — Sistema de Inventario y Ventas (Online + Feria Colina)

Aplicación web integral para la gestión de inventario, control de rentabilidad y operación de ventas multicanal de **La Bodeguita de la Melivilu**. Centraliza el stock unificado en tiempo real para evitar quiebres o sobreventas entre la venta presencial en **Feria Colina** y los **Pedidos Online**.

---

## ✨ Módulos y Funcionalidades

* **📊 Capital y Rentabilidad:** Panel de métricas financieras para visualizar capital invertido, ingresos, márgenes por producto/canal y desempeño general del negocio.
* **📦 Inventario y Kardex:** Control centralizado de catálogo (snacks saludables como Mizo, Tika, Underfive, alfajores Nutriza y accesorios), trazabilidad de entradas/salidas y control de vencimientos.
* **🛒 Pedidos Online:** Gestión de órdenes recibidas por canales digitales, control de estados de pedido (reservas pendientes de pago, preparación/picking y despacho) con descuento automático de stock.
* **🎁 Packs Armables:** Configuración de packs promocionales y personalizables combinando SKUs fijos (sabor y gramaje exactos) o cuotas flexibles por marca y categoría.
* **🏪 Feria Colina:** Interfaz ágil pensada para venta rápida en terreno durante jornadas presenciales, descontando directamente del inventario general en tiempo real.
* **⚙️ Configuración y Roles:** Administración de usuarios operadores (`admin` / `operador`) y parámetros operativos del sistema.

---

## 🛠️ Stack Tecnológico

* **Frontend:** React / TypeScript + Vite (prototipado e iterado en Google AI Studio).
* **Base de Datos y Autenticación:** Firebase Firestore (persistencia en tiempo real) y Firebase Authentication.
* **Infraestructura / Despliegue:** Google Cloud Run (`us-east1`).
* **Blueprint Backend (Referencia):** Arquitectura incluida en Go (`Chi`), PostgreSQL 16 (surtido FEFO y liberación automática de reservas expiradas) y Docker para futura migración o integración con microservicios.

---

## 🚀 Instalación y Ejecución Local (Respaldo)

1. **Clonar el repositorio:**
   ```bash
   git clone <URL_DE_TU_REPOSITORIO>
   cd <NOMBRE_DEL_PROYECTO>
   ```

2. **Instalar dependencias:**
   ```bash
   npm install
   ```

3. **Configurar variables de entorno:**
   Crea un archivo `.env` en la raíz del proyecto con las credenciales de tu proyecto de Firebase:
   ```env
   VITE_FIREBASE_API_KEY=tu_api_key
   VITE_FIREBASE_AUTH_DOMAIN=tu_proyecto.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=tu_project_id
   VITE_FIREBASE_STORAGE_BUCKET=tu_proyecto.appspot.com
   VITE_FIREBASE_MESSAGING_SENDER_ID=tu_sender_id
   VITE_FIREBASE_APP_ID=tu_app_id
   ```

4. **Levantar entorno de desarrollo:**
   ```bash
   npm run dev
   ```

---

## 🔌 Roadmap de Integraciones

- [ ] **Bot de WhatsApp:** Conexión mediante API/Webhook (servicio en Go + Docker) sincronizado con la base de datos para consultar disponibilidad en vivo, armar packs personalizados y registrar reservas online automáticamente.
- [ ] **Alertas de stock crítico y vencimiento:** Notificaciones automáticas para reposición antes de jornadas de feria.
