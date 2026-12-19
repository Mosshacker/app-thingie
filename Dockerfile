FROM node:22-alpine

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js main.html ./
RUN mkdir -p /data && chown -R node:node /app /data

ENV NODE_ENV=production
EXPOSE 3000
USER node
CMD ["npm", "start"]
