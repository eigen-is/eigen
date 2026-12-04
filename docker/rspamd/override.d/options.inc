# Only loopback is local. rspamd's default holds every private range, so a sender from a LAN or VPN that reaches a
# published port would skip the checks of where mail came from. In override.d, since local.d adds to the default.
local_addrs = ["127.0.0.0/8", "::1"];
# A message with the test string is rejected even with rejection off, and a rejected message is never stored.
gtube_patterns = "disabled";
