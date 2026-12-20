#!/bin/sh
# Sourced only by the isolated guest init. Only public peer keys cross the control port.
iproute() {
  /bin/iproute2/ip "$@"
}

vpn_start() {
  peer=$((3-n))
  local_ip="10.203.$n.1"
  peer_ip="10.203.$peer.1"
  iproute -Version >/dev/null || die VPN_IP_TOOL
  wg --version >/dev/null || die VPN_WG_TOOL
  test -d /sys/module/wireguard || die VPN_MODULE
  iproute link show dev eth0 >/dev/null || die VPN_IP_TOOL
  iproute link add dev wg0 type wireguard || die VPN_LINK
  wg genkey | wg set wg0 listen-port 51320 private-key /proc/self/fd/0 || die VPN_CONFIG
  wg show wg0 public-key || die VPN_PUBLIC
  IFS= read -r remote <&3 || die VPN_INPUT
  wg set wg0 peer "$remote" allowed-ips "$peer_ip/32" endpoint "192.168.93.$peer:51320" || die VPN_PEER
  iproute link set dev wg0 mtu 1420 up || die VPN_UP
  iproute addr add "$local_ip/32" dev wg0 || die VPN_ADDRESS
  iproute route add "$peer_ip/32" dev wg0 src "$local_ip" || die VPN_ROUTE
  iproute -4 route get "$peer_ip" | awk -v ip="$local_ip" '
    {for (i=1;i<NF;i++) {if ($i=="dev" && $(i+1)=="wg0") dev=1; if ($i=="src" && $(i+1)==ip) src=1}}
    END {exit !(src && dev)}' || die VPN_ROUTE_PROOF
  defaults=$(iproute -4 route show default) || die VPN_ROUTES
  test -z "$defaults" || die VPN_DEFAULT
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
