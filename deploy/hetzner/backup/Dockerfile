# The backup sidecar: PostgreSQL 16 client tools (pg_dump/pg_restore must be >= the server major)
# + the AWS CLI (Object Storage is S3-compatible) + openssl (client-side encryption).
# The scripts are bind-mounted from the repo (scripts/deploy, read-only), not baked in, so a
# `git pull` of the deploy files is the whole upgrade path for the backup logic.
FROM postgres:16-alpine
RUN apk add --no-cache aws-cli openssl bash coreutils \
 && adduser -D -u 10001 backup
USER 10001:10001
WORKDIR /tmp
