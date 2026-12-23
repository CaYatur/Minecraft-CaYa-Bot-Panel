# Docker

Run the panel on a home server, a NAS or a rented Linux machine and open it from any browser.

## Start

```bash
git clone https://github.com/CaYatur/Minecraft-CaYa-Bot-Panel.git
cd Minecraft-CaYa-Bot-Panel
echo "CAYA_PASSWORD=choose-a-long-password" > .env
echo "CAYA_SECRET_KEY=another-long-random-text" >> .env
docker compose up -d --build
```

Open `http://<address of the machine>:3001` and log in.

Without `CAYA_PASSWORD` the panel makes a password itself and prints it once:

```bash
docker compose logs caya-bot-panel | grep "Panel password"
```

## Settings

| Variable | What it does |
| --- | --- |
| `CAYA_PASSWORD` | Panel password, at least 8 characters. When it is set, the panel cannot change it. |
| `CAYA_SECRET_KEY` | At least 16 characters. Encrypts Microsoft tokens, Discord secrets and server login passwords on disk. Keep a copy: they cannot be read without it. |
| `CAYA_ALLOWED_HOSTS` | Host names the panel may be opened with, comma separated. Plain IP addresses always work. |
| `TZ` | Time zone for rules that run at a time of day, for example `Europe/Istanbul`. UTC by default. |
| `CAYA_PORT` | Port inside the container, 3001 by default. |

Bots, rules, schematics and logs are in the `caya-data` volume. If you mount a folder instead, it must be writable for user id 1000.

## Minecraft server on the same machine

Inside a container `127.0.0.1` is the container itself. Use the machine's network address, or add `extra_hosts: ["host.docker.internal:host-gateway"]` to the service and connect the bots to `host.docker.internal`.

## From the internet

The panel speaks plain HTTP: the password would travel unencrypted. Do not open port 3001 to the internet. Use a VPN (WireGuard, Tailscale) or a reverse proxy with HTTPS that passes the `Host` header and WebSocket connections on. With Caddy:

```text
panel.example.com {
    reverse_proxy 127.0.0.1:3001
}
```

Then set `CAYA_ALLOWED_HOSTS=panel.example.com` and publish the port on this machine only: `"127.0.0.1:3001:3001"`.

## Update

```bash
git pull
docker compose up -d --build
```

## Forgotten password

Change `CAYA_PASSWORD` in `.env` and run `docker compose up -d`. Everyone is logged out; bots and settings stay.
