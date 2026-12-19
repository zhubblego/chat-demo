FROM node:22-bookworm-slim

WORKDIR /app
COPY server.mjs ./

ENV PORT=8099
ENV DATA_DIR=/data
EXPOSE 8099

CMD ["node", "server.mjs"]
