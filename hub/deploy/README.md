# Deploy recipes

The hub needs the same 4 things on every provider. Pick the recipe that fits your server.

| Need | Why |
| --- | --- |
| A Linux server with a public DNS name | Devices dial it from anywhere |
| Port 7422 open to the internet, TLS only | The leaf port. Nothing else needs to be public |
| A TLS certificate for that name | Devices check it. Let's Encrypt works and is free |
| A disk for JetStream | The cloud inbox (INGEST) lives on it |

Keep the client port (4222) and SSH closed to the public. Reach them with an SSH tunnel or a private network.

## Docker (any provider)

Use `../docker-compose.yml`. It runs on any server with Docker: AWS EC2 or Lightsail, Google Cloud, Azure, DigitalOcean, Hetzner, a Raspberry Pi at a site. Get the certificate with certbot on the host and point `BURROW_HUB_TLS_DIR` at a folder with `hub.pem` and `hub.key`.

## systemd (small servers, no Docker)

`linux-systemd/` has a unit file and a certbot hook. Use it when the server has too little memory for Docker (under about 1 GB).

1. Install `nats-server` 2.11 in `/usr/local/bin`, and add a `nats` user.
2. Copy `../hub.conf` and your `resolver.conf` to `/etc/nats/`, and the settings to `/etc/nats/hub.env`.
3. Install `nats.service`, then `systemctl enable --now nats`.
4. `certbot certonly --standalone -d hub.example.com`, with port 80 open for renewals. Install `certbot-deploy-hook.sh` as a deploy hook, then run it once.

## Example: AWS Lightsail

Burrow's own lab hub at `hub.burrowmq.com` runs this way today: the systemd recipe on 1 Lightsail server (Ubuntu 24.04, 512 MB, about $5 a month).

- Firewall: 7422 from anywhere, 80 from anywhere (certbot renewals only), 22 from your own IP only.
- A static IP, with an A record for the hub's name.
- 1 GB of swap, because the server has only about 412 MB of free memory.
- A budget alert for the monthly cost.

1 server has no uptime promise and keeps 1 copy of each message. For production, run 3 hub servers as a JetStream cluster so each message has 3 copies.
