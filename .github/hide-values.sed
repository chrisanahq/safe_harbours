# Hides setting values in what `wrangler deploy` prints (deploy.yml). When a setting was
# changed in the Cloudflare dashboard, wrangler lists what differs from it, values included.
# web/src/lib/deploy-log.test.ts holds examples, and fails when wrangler words this differently.

# Inside that list: keep names, brackets and "...", hide everything else.
/differs from the remote configuration of your Worker/,/^(\x1b\[[0-9;]*m|[[:space:]])*Uploading the Worker will override/{
  /differs from the remote configuration of your Worker/b
  /^(\x1b\[[0-9;]*m|[[:space:]])*Uploading the Worker will override/b
  /^(\x1b\[[0-9;]*m|[[:space:]]|[-+])*(([A-Za-z0-9_.-]+|"[A-Za-z0-9_.-]+"):)?(\x1b\[[0-9;]*m|[[:space:]]|[][{}.,])*$/b
  s/^((\x1b\[[0-9;]*m|[[:space:]])*[-+](\x1b\[[0-9;]*m|[[:space:]])+(([A-Za-z0-9_.-]+|"[A-Za-z0-9_.-]+"):)?).*/\1 (hidden)/
  t
  s/^((\x1b\[[0-9;]*m|[[:space:]])*).*/\1(hidden)/
  b
}

# A second guard, should the list ever start with other words: its changed lines have a
# sign and two spaces or more. Ordinary bullets and uploaded files have one.
s/^((\x1b\[[0-9;]*m|[[:space:]])*[-+](\x1b\[[0-9;]*m)* {2,}(([A-Za-z0-9_.-]+|"[A-Za-z0-9_.-]+"):)?).*/\1 (hidden)/
