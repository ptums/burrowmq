#!/bin/sh
# certbot runs this after it gets or renews the hub's Let's Encrypt certificate.
# Install as /etc/letsencrypt/renewal-hooks/deploy/burrow-nats.sh (mode 755).
# It copies the new certificate to where NATS reads it, then reloads NATS. The reload keeps
# device connections open and picks up the new certificate.
# certbot sets RENEWED_LINEAGE to the certificate's folder, for example /etc/letsencrypt/live/hub.example.com
set -eu
install -o nats -g nats -m 644 "$RENEWED_LINEAGE/fullchain.pem" /etc/nats/tls/hub.pem
install -o nats -g nats -m 600 "$RENEWED_LINEAGE/privkey.pem" /etc/nats/tls/hub.key
systemctl reload nats
