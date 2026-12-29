#!/bin/sh
set -eu
umask 077
case "${ICECAST_PASSWORD:-}" in
  ''|*[!a-zA-Z0-9_-]*)
    echo "ICECAST_PASSWORD must contain only letters, digits, underscores or hyphens." >&2
    exit 1 ;;
esac

# The stack does not use the admin or relay accounts.
secret() {
  od -An -N24 -tx1 /dev/urandom | tr -d ' \n'
}
cat > /tmp/icecast.xml <<EOF
<icecast>
  <location>LAN</location>
  <admin>admin@localhost</admin>
  <hostname>icecast.local</hostname>
  <listen-socket><port>8000</port></listen-socket>
  <authentication>
    <source-password>${ICECAST_PASSWORD}</source-password>
    <relay-password>$(secret)</relay-password>
    <admin-user>admin</admin-user>
    <admin-password>$(secret)</admin-password>
  </authentication>
  <paths>
    <logdir>/tmp</logdir>
    <webroot>/usr/share/icecast2/web</webroot>
    <adminroot>/usr/share/icecast2/admin</adminroot>
  </paths>
  <logging>
    <errorlog>-</errorlog>
    <accesslog>access.log</accesslog>
    <loglevel>2</loglevel>
    <logsize>1024</logsize>
  </logging>
</icecast>
EOF
unset ICECAST_PASSWORD
exec icecast2 -c /tmp/icecast.xml
