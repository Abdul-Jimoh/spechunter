# The hosted demo: the hunt server with the Site, the demo shop and the traffic generator in one container.
# The three tokens come from Fly secrets at run time; nothing here names or holds them.

FROM node:22.23.5-bookworm-slim AS build
WORKDIR /app
COPY . .
RUN npm ci
RUN npm run build:site
RUN npm run build -w demo/shop
RUN npm prune --omit=dev

FROM node:22.23.5-bookworm-slim AS runtime
# setpriv comes with util-linux, which the slim image keeps; fail the build here rather than at start-up.
RUN command -v setpriv
WORKDIR /app
# Owned by root and only readable by the node user; the databases live on the /data volume.
# The launcher sets SPECHUNTER_REPO_DIR to /app for the Suspected Area search. The image has no .git and no git, so
# that search walks the directory instead of asking git which files are tracked: the .dockerignore is what keeps
# private files (.env files, .claude/, CLAUDE.md, docs/PROGRESS.md and other git-ignored markdown) out of the image
# and so out of that search. test/deploy-config.test.ts checks those patterns.
COPY --from=build /app /app
EXPOSE 4318
ENTRYPOINT ["/bin/sh", "/app/deploy/entrypoint.sh"]
