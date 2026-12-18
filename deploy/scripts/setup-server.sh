#!/usr/bin/env bash
# One-time preparation of a fresh Azure Ubuntu VM. Run as the admin user:
#   bash deploy/scripts/setup-server.sh
set -euo pipefail

echo '== Docker'
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
  echo 'Docker installed. Log out and back in (or run: newgrp docker) before deploying.'
fi

echo '== Swap (headroom for small VMs, and for BUILD_LOCALLY builds)'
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
echo 'Done. Azure Ubuntu images have no host firewall rules to change; ports are opened in'
echo "the VM's network security group (see deploy/README.md). Then follow deploy/README.md."
