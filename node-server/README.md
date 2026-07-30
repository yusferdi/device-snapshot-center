# Device Snapshot Node Server

Server cadangan untuk Agent 3 yang berjalan sebagai aplikasi Node.js cPanel
Passenger. Implementasi ini mempertahankan kontrak endpoint agent PHP agar
agent dapat berpindah server tanpa restart.

## Environment

Semua nilai berikut wajib disediakan oleh cPanel Setup Node.js App:

```dotenv
DSC_ADMIN_USER=
DSC_ADMIN_PASSWORD=
DSC_ENROLLMENT_CODE=
DSC_SESSION_SECRET=
DSC_DATA_ROOT=/home/USER/device-snapshot-data
DSC_RELEASE=
```

Passenger menyediakan `PORT` secara otomatis. Jangan menetapkan port publik
atau menyimpan secret di repository.

## Validasi lokal

```powershell
npm.cmd ci
npm.cmd run check
node ..\scripts\verify-node-deployment.mjs http://127.0.0.1:3000
```

## cPanel

- Domain: `snapshot.maumam.id`
- Application root: `/home/maumamid/device-snapshot-center`
- Startup file: `app.js`
- Runtime: Node.js 20 atau lebih baru
- Data root: `/home/maumamid/device-snapshot-data`

Workflow repository MauMAM membuat subdomain, mendaftarkan aplikasi Passenger,
memasang dependency, mengatur environment, dan menyentuh `tmp/restart.txt`
secara idempotent.
