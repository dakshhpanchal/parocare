#!/usr/bin/env bash
# One-time preparation of a fresh Oracle Cloud Ubuntu server. Run as the default user:
#   bash deploy/scripts/setup-server.sh
set -euo pipefail

echo '== Docker'
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
  echo 'Docker installed. Log out and back in (or run: newgrp docker) before deploying.'
fi

echo '== Firewall: open HTTP and HTTPS'
# Oracle's Ubuntu images ship iptables rules that reject everything but SSH, in addition
# to the VCN security list. Both must allow 80 and 443.
for port in 80 443; do
  if ! sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null; then
    sudo iptables -I INPUT 5 -p tcp -m state --state NEW --dport "$port" -j ACCEPT
  fi
done
if ! sudo iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null; then
  sudo iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT
fi
if command -v netfilter-persistent >/dev/null; then
  sudo netfilter-persistent save
else
  sudo apt-get update -y && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent
  sudo netfilter-persistent save
fi

echo '== Swap (builds of the web apps need memory on small shapes)'
if [ "$(swapon --show | wc -l)" -eq 0 ]; then
  sudo fallocate -l 4G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo '== Automatic security updates'
sudo apt-get install -y unattended-upgrades >/dev/null
sudo dpkg-reconfigure -f noninteractive unattended-upgrades

echo
echo 'Done. Also allow TCP 80 and 443 (and UDP 443) from 0.0.0.0/0 in the instance'
echo "subnet's security list in the Oracle Cloud console. Then follow deploy/README.md."
