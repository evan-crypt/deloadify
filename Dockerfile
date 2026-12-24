FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/rewards.json ./
COPY server/src ./src
USER node
CMD ["node", "src/index.js"]
