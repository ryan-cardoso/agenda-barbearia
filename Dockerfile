# Demo local da Agenda da Barbearia: Node 24 + node:sqlite, sem dependências npm em runtime.
# O mesmo Worker de produção (src/worker.mjs) roda contra SQLite em vez de D1.
FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

# Somente o necessário para servir a demo; testes e docs ficam fora da imagem.
COPY package.json ./
COPY local ./local
COPY src ./src
COPY public ./public
COPY migrations ./migrations

# Usuário sem privilégio e volume persistente para o banco SQLite.
RUN useradd --system --create-home --uid 10001 barbeiro \
  && mkdir -p /data \
  && chown -R barbeiro:barbeiro /app /data
USER barbeiro

ENV HOST=0.0.0.0 PORT=8787 DB_FILE=/data/agenda.sqlite
EXPOSE 8787
VOLUME ["/data"]

# Healthcheck na rota pública mais leve, sem instalar ferramentas extras na imagem.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/public').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node","local/server.mjs"]