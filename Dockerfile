FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
# Gesundheitscheck (Suga startet bei Ausfall neu)
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Speicher begrenzen (Suga Free: 256 MiB) und sauber beenden lassen
CMD ["node", "--max-old-space-size=160", "src/server.js"]
