#!/bin/sh
# Sourced only by the isolated guest init. Only public peer keys cross the control port.
vpn_start() {
  peer=$((3-n))
  local_ip="10.203.$n.1"
  peer_ip="10.203.$peer.1"
  iproute link add dev wg0 type wireguard || return 1
  wg genkey | wg set wg0 listen-port 51320 private-key /proc/self/fd/0 || return 1
  wg show wg0 public-key || return 1
  IFS= read -r remote <&3 || return 1
  wg set wg0 peer "$remote" allowed-ips "$peer_ip/32" endpoint "192.168.93.$peer:51320" || return 1
  iproute link set dev wg0 mtu 1420 up || return 1
  iproute addr add "$local_ip/32" dev wg0 || return 1
  iproute route add "$peer_ip/32" dev wg0 src "$local_ip" || return 1
  iproute -4 route get "$peer_ip" | grep -Fq "dev wg0 src $local_ip" || return 1
  test -z "$(iproute -4 route show default)" || return 1
  printf '%s\n' VPN_READY
}

vpn_proof() {
  wg show wg0 latest-handshakes | awk 'NR==1 && $2>0 {ok=1} END{exit !(NR==1 && ok)}' &&
  wg show wg0 transfer | awk 'NR==1 && $2>0 && $3>0 {ok=1} END{exit !(NR==1 && ok)}'
}

# The unprivileged product reads ordinary JSON from the FIFO. Only the runner writes to fd 3.
vpn_forward() {
  while IFS= read -r payload; do
    case "$payload" in
      VPN_PROOF)
        if vpn_proof; then echo VPN_VERIFIED >&3; else echo VPN_ERROR >&3; fi;;
      VPN_DROP)
        if iproute addr del "$local_ip/32" dev wg0; then echo VPN_DROPPED >&3; else echo VPN_ERROR >&3; fi;;
      VPN_RESTORE)
        if iproute addr add "$local_ip/32" dev wg0 &&
           iproute route replace "$peer_ip/32" dev wg0 src "$local_ip"; then
          echo VPN_RESTORED >&3
        else
          echo VPN_ERROR >&3
        fi;;
      *) printf '%s\n' "$payload";;
    esac
  done
}
