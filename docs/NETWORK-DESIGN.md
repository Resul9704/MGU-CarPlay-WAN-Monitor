# Network design and safety gates

## Intended topology

Honor hotspot (Wi-Fi) → MGU Wi-Fi uplink (`mgu-uplink`) → routing on MGU → CarPlay Wi-Fi segment → iPhone.

The iPhone remains a normal wireless CarPlay client. Its Lightning cable may charge it, but it does not carry wired CarPlay on the G30 ID7 implementation described by BMW. The iPhone must keep the BMW Wi-Fi association for Wireless CarPlay; this project does not make the iPhone join the Honor hotspot.

## Why 0.1.0 is monitor-only

The MGU Store documents an uplink which can join an external phone hotspot while the car's hotspot and Wireless CarPlay remain available. That documents coexistence, not IP forwarding from the CarPlay subnet through the uplink.

A safe bridge needs positive identification of:

1. the exact MGU interface/subnet used by the iPhone for CarPlay;
2. the exact uplink interface, gateway and policy-routing mark/table used by the installed `mgu-uplink` version;
3. whether the uplink has native IPv6 or IPv4 only;
4. available kernel support for IPv6 forwarding, RA sockets, nftables/iptables NAT66 and, for IPv4-only destinations, a working DNS64/NAT64 implementation;
5. whether the CarPlay subnet already receives Router Advertisements, to avoid conflicting default routes.

A route in table 110 is not proof of Internet reachability. Interface RX/TX counters are not proof that forwarded packets belong to the iPhone. Therefore this version intentionally does not call `sysctl`, `ip route add`, `ip rule add`, `nft`, `iptables`, `radvd`, or change Wi-Fi configuration.

## Acceptance criteria for a future forwarding release

- exact interfaces verified on the target G30 MGU;
- external Wi-Fi uplink and CarPlay coexist after a cold boot and reconnect;
- iPhone confirms the CarPlay network as Internet-capable (where supported by iOS);
- IPv6-native and IPv4-only destinations both tested;
- DNS requests are resolved through the Honor uplink;
- a rate limit protects CarPlay audio/video airtime;
- CarPlay stays connected during sustained browsing;
- service uninstall restores every route, firewall and sysctl setting;
- no credentials, VIN, BSSID or full SSID leave the head unit.

## Performance note

The iPhone and the MGU share the CarPlay radio channel. Any forwarded byte can compete with CarPlay audio and screen traffic; a future forwarding implementation must use conservative shaping and a hard off switch.
