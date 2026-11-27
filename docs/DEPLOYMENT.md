# Deploying RektaBuild HRM to AWS EC2

Manual deployment guide matching the approach used for the Inventory module:
dedicated Ubuntu EC2, Node.js 24 via NVM, PM2 + systemd, Nginx reverse proxy,
Let's Encrypt HTTPS, MySQL on the same instance.

> **Status:** commands below are the procedure to run; nothing here has been
> executed against a live server from this repository. Verify each step's
> output before continuing — do not claim success without it.

## 0. Prerequisites

- An Ubuntu 22.04/24.04 EC2 instance (t3.small / ~1 GiB RAM is the reference).
- A DNS `A` record for the HRM subdomain (e.g. `hrm.yourdomain.edu`) pointing
  to the instance's **Elastic IP / public IP**.
- Your administrator `.pem` key for SSH, and (optionally) a GitHub
  **deploy key** for cloning — these are different credentials.
- Node.js **24** installed through NVM (see step 1).

## 1. Runtime and packages

```bash
ssh -i your-key.pem ubuntu@<EC2_PUBLIC_IP>

# Node 24 via NVM
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install 24
nvm alias default 24
node -v   # expect v24.x

# Swap: a 1 GiB instance needs ~2 GiB swap so MySQL+Node don't OOM.
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h   # verify swap is listed

# MySQL 8
sudo apt update && sudo apt install -y mysql-server nginx certbot python3-certbot-nginx git
sudo systemctl enable --now mysql nginx
```

## 2. Application user (least privilege)

Create a dedicated OS user and a dedicated MySQL database + user. Do **not**
reuse another module's database or credentials.

```bash
sudo useradd --system --shell /usr/sbin/nologin --home-dir /var/www/hrm hrm
sudo mkdir -p /var/www/hrm
sudo chown hrm:hrm /var/www/hrm
```

As `root` in MySQL:

```sql
CREATE DATABASE Rekta_HRM CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'hrm_app'@'localhost' IDENTIFIED BY '<strong-private-password>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP
  ON Rekta_HRM.* TO 'hrm_app'@'localhost';
FLUSH PRIVILEGES;
```

Notes on grants:

- `CREATE/ALTER/INDEX/DROP` are needed **only** so `sequelize.sync()` can
  create the initial schema on first deploy. After the schema exists you may
  tighten to `SELECT, INSERT, UPDATE, DELETE`.
- Keep a separate `hrm_admin` MySQL user (or use `root` interactively) for
  reviewed additive migrations — never give the runtime user more than it
  needs long-term.

## 3. Code checkout

```bash
# Option A — GitHub HTTPS with a token, or Option B — deploy key (read-only):
sudo -u hrm git clone git@github.com:<org>/Rekta-HRM.git /var/www/hrm/app
# or: sudo -u hrm git clone https://github.com/<org>/Rekta-HRM.git /var/www/hrm/app

cd /var/www/hrm/app
npm ci --omit=dev
sudo -u hrm mkdir -p logs models/hrm/uploads/hrm-docs
```

If HTTPS auth fails, add a **repository-scoped, read-only deploy key**:

```bash
sudo -u hrm ssh-keygen -t ed25519 -f /var/www/hrm/.ssh/id_ed25519 -N ''
sudo -u hrm cat /var/www/hrm/.ssh/id_ed25519.pub   # add this in GitHub → repo → Deploy keys
```

The EC2 login `.pem` and the GitHub deploy key are unrelated credentials.

## 4. Environment

```bash
cd /var/www/hrm/app
sudo -u hrm cp .env.example .env
sudo -u hrm nano .env
```

Production `.env` (no real values committed anywhere):

```ini
NODE_ENV=production
PORT=3001
HOST=127.0.0.1
APP_BASE_URL=https://hrm.yourdomain.edu
TRUST_PROXY=1
COOKIE_SECURE=true

DB_HOST=localhost
DB_PORT=3306
DB_NAME=Rekta_HRM
DB_USER=hrm_app
DB_PASSWORD=<the strong password from step 2>
DB_SSL=false

SESSION_SECRET=<output of: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))">
SESSION_STORE=mysql

HRM_API_KEY=<output of: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
HR_REST_DAYS=0
```

`HRM_API_KEY` is issued **privately** to the Payroll (and, if needed,
Accounting) backend team — see `docs/HRM-API.md`. It is never sent to
browsers.

## 5. Schema and admin (non-destructive)

```bash
cd /var/www/hrm/app

# Creates missing tables only — never drops or force-syncs.
sudo -u hrm npm run hrm:migrate

# Creates the FIRST admin interactively. Does NOT create demo employees or
# demo passwords. Do NOT run `npm run hrm:seed` on production.
sudo -u hrm npm run hrm:admin
# or non-interactively:
sudo -u hrm npm run hrm:admin -- --email admin@yourdomain.edu --name "HR Admin"
```

### Upgrading an existing database

`sync()` only creates missing tables; it never alters existing ones. If the
database predates the resignation columns on `hrm_employees`, apply these
reviewed additive statements manually **after a backup**:

```sql
ALTER TABLE hrm_employees
  ADD COLUMN resignationDate DATE NULL,
  ADD COLUMN resignationReason VARCHAR(500) NULL,
  ADD COLUMN resignationStatus ENUM('pending','approved','rejected') NULL,
  ADD COLUMN resignationReviewedBy INT NULL,
  ADD COLUMN resignationReviewedAt DATETIME NULL,
  ADD COLUMN resignationReviewRemarks VARCHAR(255) NULL;
```

(Verify against `models/hrm/index.js` — adjust if the live schema differs.)

## 6. Local smoke test before PM2

```bash
cd /var/www/hrm/app
sudo -u hrm HOST=127.0.0.1 PORT=3001 NODE_ENV=production \
  node index.js &
sleep 3
curl -i http://127.0.0.1:3001/            # expect 200 or redirect to /login
curl -i http://127.0.0.1:3001/api/hrm/employees
# expect 401 {"error":"Unauthorized"} — proves the API is up and gated
curl -i http://127.0.0.1:3001/health
# expect 200 {"status":"ok"}; 503 means database connectivity is unavailable
kill %1
```

## 7. PM2

```bash
cd /var/www/hrm/app
sudo -u hrm pm2 start ecosystem.config.cjs --env production
sudo -u hrm pm2 save
# Run the exact command PM2 prints, e.g.:
sudo env PATH=$PATH:/usr/bin /usr/lib/node_modules/pm2/bin/pm2 startup systemd -u hrm --hp /var/www/hrm
# then execute the generated `sudo env PATH=... systemctl enable pm2-hrm` line
sudo -u hrm pm2 list
sudo -u hrm pm2 logs rektabuild-hrm --lines 50
```

After any `pm2 restart`, **wait for the `XianFire running at` log line**
before testing HTTP — the port is not open until then.

## 8. Nginx (HTTP bootstrap)

```bash
sudo cp deploy/nginx-hrm.conf /etc/nginx/sites-available/hrm
sudo sed -i 's/__HRM_DOMAIN__/hrm.yourdomain.edu/g; s/__HRM_PORT__/3001/g' \
  /etc/nginx/sites-available/hrm
sudo ln -s /etc/nginx/sites-available/hrm /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
curl -I http://hrm.yourdomain.edu/   # proxies to Node (may still be HTTP)
```

## 9. HTTPS via Certbot

```bash
sudo certbot --nginx -d hrm.yourdomain.edu
# choose "Redirect" when asked — Certbot writes the 443 block + HTTP→HTTPS redirect
sudo certbot renew --dry-run
```

## 10. Security group

In the EC2 console / `aws ec2 authorize-security-group-ingress`:

| Port | Source | Purpose |
|---|---|---|
| 22 | your admin IP only (`x.x.x.x/32`) | SSH |
| 80 | `0.0.0.0/0` | ACME + redirect to HTTPS |
| 443 | `0.0.0.0/0` | HTTPS |
| 3001, 3306 | **nothing** | Node and MySQL stay on loopback/VPC-internal |

## 11. Verification checklist

- [ ] `curl -I https://hrm.yourdomain.edu/` → 200/redirect over HTTPS
- [ ] Browser login works; DevTools shows the session cookie with
      `Secure`, `HttpOnly`, `SameSite=Lax`
- [ ] `curl https://hrm.yourdomain.edu/api/hrm/employees` → `401` without key
- [ ] `curl -H "X-API-Key: $HRM_API_KEY" https://hrm.yourdomain.edu/api/hrm/employees` → JSON
- [ ] `curl -H "X-API-Key: wrong" ...` → 401/403 (session fallback denies)
- [ ] HTTP → HTTPS redirect works (`curl -I http://hrm.yourdomain.edu/`)

## 12. Operations

**Logs**

```bash
sudo -u hrm pm2 logs rektabuild-hrm
sudo tail -f /var/log/nginx/hrm.error.log   # if you split logs per site
sudo journalctl -u mysql -f
```

**Updates**

```bash
cd /var/www/hrm/app
sudo -u hrm git pull
npm ci --omit=dev
sudo -u hrm npm run hrm:migrate     # additive only; review ALTERs first if schema changed
sudo -u hrm pm2 reload rektabuild-hrm
```

**Backup** (cron daily, keep off-box copy):

```bash
mysqldump --single-transaction Rekta_HRM | gzip > ~/backups/hrm-$(date +%F).sql.gz
# plus: tar the uploads dir  models/hrm/uploads/hrm-docs/
```

**Rollback**

```bash
cd /var/www/hrm/app
sudo -u hrm git checkout <previous-tag-or-sha>
npm ci --omit=dev
sudo -u hrm pm2 reload rektabuild-hrm
# DB: restore the pre-deploy mysqldump ONLY if the release required it —
# migrations here are additive, so code rollback alone is usually enough.
```

## 13. What this deploy does NOT include

- No Docker, no shared database with other modules.
- No CORS configuration: Payroll/Accounting call the API server-to-server;
  browsers only talk to HRM same-origin.
- `HRM_API_KEY` authorizes read access to the whole `/api/hrm` surface. If a
  consumer needs narrower access, issue per-consumer keys (requires a small
  middleware change — ask before deploying).
