# The milter listens on a socket in a volume only Postfix also mounts, so no one else can hand rspamd a message under a
# client address of their own, or name a file for it to read, which rspamd allows on any unix socket. It scans itself: a scanner of its own beside it would, while down, have it answer try
# again later instead of letting Postfix take the mail unscored. Its verdict header is X-Eigen-Spam, written only at
# add_header or worse after it drops any copy. In override.d, since local.d would add a second socket and upstream.
bind_socket = "/run/rspamd/milter.sock mode=0666";
upstream "local" {
  default = yes;
  self_scan = yes;
}
spam_header = "X-Eigen-Spam";
