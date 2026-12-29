# Hides the values in the list of differences that `wrangler deploy` prints (deploy.yml).
# A line of that list starts with - or +, after spaces and colour codes. Kept as they
# are: the uploaded files ("+ /_astro/…").
/^(\x1b\[[0-9;]*m|[[:space:]])*[-+](\x1b\[[0-9;]*m|[[:space:]])*\//b
s/^((\x1b\[[0-9;]*m|[[:space:]])*[-+](\x1b\[[0-9;]*m|[[:space:]])*"?[A-Za-z0-9_.-]+"?:).*/\1 (hidden)/
t
s/^((\x1b\[[0-9;]*m|[[:space:]])*[-+](\x1b\[[0-9;]*m|[[:space:]])+)[^[:space:]].*/\1(hidden)/
