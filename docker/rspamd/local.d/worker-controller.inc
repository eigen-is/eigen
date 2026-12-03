# /learnspam and /learnham are privileged commands, so both passwords are the one. A plain one, read from the
# environment: a hash made at start would put it on a command line, where the host's process list shows it.
password = "{= env.PASSWORD =}";
enable_password = "{= env.PASSWORD =}";

# The controller listens on the Docker network. With file inputs on, any client there could name a file in this
# container for rspamd to read and scan.
allow_file_and_shm_inputs = false;
