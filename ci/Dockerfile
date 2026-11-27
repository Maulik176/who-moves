# Offline gate image: Node + git, nothing else. Built once (with network), run with --network none.
FROM node:22-alpine
RUN apk add --no-cache git && git config --system --add safe.directory '*'
