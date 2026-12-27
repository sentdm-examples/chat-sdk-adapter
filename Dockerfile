# The example FAQ bot as a container: it serves POST /webhooks/sent and GET /healthz. Settings come from the environment, never from the image.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000
COPY package.json package-lock.json ./
# The examples run with tsx, which is a development dependency, so everything is installed.
RUN npm ci --include=dev --ignore-scripts
COPY . .
# A checkout can hold files that only their owner may read (mode 600), and COPY keeps modes. The app runs as the node user.
RUN chmod -R a+rX /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# node runs the bot itself and tsx is loaded into it, so that SIGTERM from a deploy reaches the bot and not a wrapper process.
CMD ["node", "--import", "tsx", "examples/faq-bot/index.ts"]
