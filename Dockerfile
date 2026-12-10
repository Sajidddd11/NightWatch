FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY src ./src
# run as the unprivileged "node" user that ships with the image
USER node
ENV PORT=3000
EXPOSE 3000
CMD ["node", "src/server.js"]
