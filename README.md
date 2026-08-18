# pg-backup

Ferramenta em Docker para **backup agendado de bancos PostgreSQL**, com interface web.
Você informa a string de conexão, escolhe a frequência e a pasta do host onde os arquivos ficam salvos.

![stack](https://img.shields.io/badge/node-22-green) ![pg](https://img.shields.io/badge/pg__dump-13%20a%2018-blue)

## O que ela faz

- Vários bancos/jobs, cada um com sua própria conexão e agendamento (cron).
- `pg_dump` nos formatos **custom (.dump)**, **plain (.sql / .sql.gz)** ou **tar**.
- Escolha automática da versão do `pg_dump` conforme a versão do servidor (13 a 18 embutidas).
- Retenção automática: manter os últimos N arquivos e/ou apagar depois de N dias.
- Backup manual ("Backup agora"), teste de conexão, histórico de execuções com erro, tamanho e duração.
- Download e exclusão dos arquivos pela interface.
- Strings de conexão gravadas **criptografadas** (AES-256-GCM); a senha nunca aparece na interface nem na lista de processos.
- Login com usuário e senha.

## Instalação rápida

```bash
git clone <este-repositorio> pg-backup && cd pg-backup
cp .env.example .env
```

Edite o `.env` — o principal é a pasta do host onde os backups serão gravados:

```ini
BACKUP_PATH=/mnt/hd-backup/postgres   # Linux/macOS
# BACKUP_PATH=D:/backups/postgres     # Windows (Docker Desktop)
WEB_PORT=8080
TZ=America/Sao_Paulo
AUTH_USER=admin
AUTH_PASSWORD=uma-senha-forte
APP_SECRET=                            # openssl rand -hex 32
PUID=1000                              # id -u  (dono dos arquivos no host)
PGID=1000                              # id -g
```

Suba:

```bash
docker compose up -d --build
```

Abra `http://localhost:8080`, faça login e clique em **+ Novo backup**.

## Onde os arquivos ficam salvos

O container escreve em `/backups`, que é o volume mapeado para `BACKUP_PATH` no host:

```
BACKUP_PATH/
  producao-loja/
    producao-loja_20260818-020000.dump
    producao-loja_20260819-020000.dump
  clientes/erp/
    erp_20260819-030000.sql.gz
```

Cada job tem um campo **Subpasta**, que cria a pasta dentro de `BACKUP_PATH`.
Para mudar o destino no host depois, altere `BACKUP_PATH` no `.env` e rode `docker compose up -d`.

## Criando um job

| Campo | Exemplo | Observação |
|---|---|---|
| Nome | `Produção - Loja` | vira o prefixo dos arquivos |
| String de conexão | `postgresql://user:senha@10.0.0.5:5432/loja?sslmode=require` | também aceita `host=... dbname=...` |
| Frequência | `Diário às 02:00` | ou cron livre (`0 */6 * * *`) |
| Subpasta | `producao/loja` | pasta dentro de `BACKUP_PATH` |
| Formato | `custom` | melhor opção: comprime e permite restauração seletiva |
| Retenção | `manter 7` / `apagar após 30 dias` | `0` desliga a regra |

O botão **Testar conexão** mostra versão do servidor, banco, tamanho e usuário antes de salvar.

### Conectando a um Postgres que roda no mesmo host

- Postgres em container na mesma rede Docker: use o nome do serviço (`postgresql://user:senha@meu-postgres:5432/banco`).
- Postgres instalado direto no host: use `host.docker.internal` (Docker Desktop) ou adicione
  `extra_hosts: ["host.docker.internal:host-gateway"]` ao serviço no Linux.

## Restaurando um backup

```bash
# formato custom (.dump)
pg_restore -h localhost -U postgres -d loja_restaurada --clean --if-exists producao-loja_20260818-020000.dump

# formato plain (.sql.gz)
gunzip -c producao-loja_20260818-020000.sql.gz | psql -h localhost -U postgres -d loja_restaurada
```

## Variáveis de ambiente

| Variável | Padrão | Para que serve |
|---|---|---|
| `WEB_PORT` | `8080` | porta da interface no host |
| `BACKUP_PATH` | `./backups` | **pasta do host onde os backups são salvos** |
| `DATA_PATH` | `./data` | configuração dos jobs |
| `TZ` | `UTC` | fuso dos agendamentos e do nome dos arquivos |
| `AUTH_ENABLED` | `true` | `false` desliga o login (use só em rede confiável) |
| `AUTH_USER` / `AUTH_PASSWORD` | `admin` / gerada | acesso à interface; se vazia, é gerada e exibida no log |
| `APP_SECRET` | gerada em `/data/secret.key` | chave que criptografa as conexões |
| `PUID` / `PGID` | `1000` | dono dos arquivos gerados no host |
| `SESSION_TTL_HOURS` | `12` | validade do login |
| `MAX_RUN_LOGS` | `200` | execuções guardadas no histórico por job |
| `TRUST_PROXY` | `false` | `true` atrás de proxy HTTPS (cookie `Secure`) |

## Operação

```bash
docker compose logs -f pg-backup     # acompanhar execuções
docker compose restart pg-backup     # recarregar agendamentos
docker compose down                  # parar (dados e backups ficam no host)
```

## Notas de segurança

- Guarde o `APP_SECRET`: sem ele, as conexões salvas em `/data/db.json` não podem ser lidas.
- A senha do banco só trafega em variável de ambiente do processo `pg_dump` (não aparece em `ps`).
- Publique a interface atrás de um proxy com HTTPS se ela sair da rede local, e mantenha `AUTH_ENABLED=true`.
- Faça uma cópia externa dos arquivos: backup na mesma máquina do banco não protege contra perda do host.

## API

Tudo que a interface faz está disponível em `/api` (autenticado por cookie de sessão):
`GET /api/jobs`, `POST /api/jobs`, `PUT /api/jobs/:id`, `DELETE /api/jobs/:id`,
`POST /api/jobs/:id/run`, `POST /api/jobs/:id/toggle`, `GET /api/jobs/:id/backups`,
`GET /api/jobs/:id/backups/:arquivo/download`, `POST /api/test-connection`, `GET /api/runs`, `GET /api/health`.

## Rodando sem Docker (desenvolvimento)

```bash
npm install
DATA_DIR=./data BACKUP_DIR=./backups AUTH_ENABLED=false npm start
```

Precisa do `pg_dump` no `PATH` (ou aponte `PG_CLIENT_ROOT` para o diretório dos clients).

## Publicação automática no Docker Hub

O workflow [.github/workflows/docker-publish.yml](.github/workflows/docker-publish.yml) publica a imagem
**apenas quando a versão do `package.json` muda** em relação ao commit anterior (push em `main`/`master`).
Se a versão não mudou, o job de build nem começa.

**Configuração (uma vez):** em *Settings → Secrets and variables → Actions* do repositório:

| Tipo | Nome | Valor |
|---|---|---|
| Secret | `DOCKERHUB_USERNAME` | seu usuário no Docker Hub |
| Secret | `DOCKERHUB_TOKEN` | um *access token* criado em hub.docker.com → Account Settings → Personal access tokens |
| Variable (opcional) | `DOCKERHUB_IMAGE` | nome do repositório na Hub (padrão: `pg-backup`) |
| Variable (opcional) | `PLATFORMS` | padrão `linux/amd64,linux/arm64`; use só `linux/amd64` para builds mais rápidos |

**Como lançar uma versão:**

```bash
npm version patch    # ou minor / major - atualiza o package.json
git push
```

Tags geradas para `1.2.3`: `1.2.3`, `1.2`, `1`, `latest`.
Versões de pré-lançamento (`1.3.0-beta.1`) publicam **somente** a tag exata, sem mexer no `latest`.
Também dá para publicar manualmente em *Actions → Publicar no Docker Hub → Run workflow* marcando **force**.

**Usando a imagem publicada** em vez de compilar local — troque no `docker-compose.yml`:

```yaml
services:
  pg-backup:
    image: SEU_USUARIO/pg-backup:latest   # remova a linha "build: ."
```
