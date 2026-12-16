# Jinsi ya kuwasha
1. Node 18+. `npm install`
2. `cp .env.example .env` kisha jaza MongoDB, Dvary Pay.
3. `npm start`, fungua http://localhost:3000. Ingia kwa ADMIN_EMAIL/ADMIN_PASSWORD (admin mkuu).
4. Dvary Pay > API & Keys: Webhook URL = https://DOMAIN-YAKO/webhooks/dvary
- Anza na key ya test (tumia /simulate kwenye docs), kisha live.
- Video iwe MP4 (H.264/AAC). Zinahifadhiwa kwenye folda `media/` (ihifadhi backup).
- Link lazima iwe ya moja kwa moja ya faili la MP4 (si YouTube). Mtu aliyelipa anaweza kuiona link hiyo.

# VPS (Ubuntu)
`sudo npm i -g pm2 && pm2 start server.js --name video && pm2 save && pm2 startup`
Nginx, ndani ya `server {}`:
```
client_max_body_size 2G;
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_read_timeout 600s;
}
```
Kisha SSL: `sudo certbot --nginx -d DOMAIN-YAKO`
- Video za VIP fupi (dakika 5 au chini) hupewa preview ya robo ya urefu.
