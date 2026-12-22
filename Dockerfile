FROM node:22-bookworm AS build
WORKDIR /home/node/app
RUN chown node:node .
USER node

COPY --chown=node:node package*.json ./
RUN --mount=type=cache,id=lmc-api-npm,target=/home/node/.npm,uid=1000,gid=1000 \
    npm_config_build_from_source=bcrypt \
    npm_config_nodedir=/usr/local \
    npm ci --no-audit --no-fund

COPY --chown=node:node nest-cli.json tsconfig*.json ./
COPY --chown=node:node src/ ./src/
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-bookworm AS production
WORKDIR /home/node/app
RUN chown node:node .
ENV NODE_ENV=production
USER node

COPY --from=build --chown=node:node /home/node/app/package.json ./
COPY --from=build --chown=node:node /home/node/app/node_modules ./node_modules
COPY --from=build --chown=node:node /home/node/app/dist ./dist
RUN mkdir -p uploads/courses uploads/src

EXPOSE 3333
CMD ["node", "dist/main"]