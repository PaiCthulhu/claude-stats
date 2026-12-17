# CLAUDE.md — claude-stats

O `README.md` é a referência do produto: o que cada número significa, de onde vêm os dados, configuração e
limitações. Leia a seção pertinente antes de mexer em cálculo de tokens, de % ou de contas. O comportamento observado
das ferramentas de fora (CLI do Claude Code, Claude Desktop, claude-swap) está em `docs/ferramentas-externas.md`.

## Rodar e testar

- Node 26 ou mais novo (usa `node:sqlite` e `Temporal`), sem dependências npm.
- `npm test` roda a suíte (`node --test`). Os testes usam `test/fixtures/config.json` e `test/fixtures/accounts.json`,
  nunca o `config.json` e o `accounts.json` da raiz, que refletem a conta de quem instala.
- O serviço roda no PM2 (`pm2 list` mostra o nome), sem watch: mudança em `src/` só vale depois de
  `pm2 restart <nome>`. Os arquivos de `public/` são lidos do disco a cada requisição.
- **Nunca reinicie com `--update-env`.** Ele copia o ambiente da sua sessão para o serviço (`CLAUDE_CONFIG_DIR`,
  `CLAUDECODE`...), e o PM2 guarda essas variáveis mesmo depois de outro restart: para limpar, só recriando o
  processo. Em 12/2026 isso fez o probe principal ler a conta da side (README, "De onde vêm os dados").

## Cuidados

- **Probe do %.** Só roda com `USAGE_PROBE=on` no `.env`, e o padrão é desligado de propósito (README, "Leitura do % do
  limite"): não mude o padrão. O argv de `claude -p /usage` é fixo e o spawn é sem shell. Argumento alterado chega ao `claude`
  como mensagem para o modelo e gasta cota a cada 15 minutos. Não mexa nisso sem rever o disjuntor (README, "De onde
  vêm os dados").
- **`data/account-history.jsonl`** é a linha do tempo de contas e não pode ser refeita a partir dos transcripts.
  Nunca apague, nem para reimportar do zero.
- `data/`, `.env` e `accounts.json` são da máquina e ficam fora do git.
- **Marca de terceiro não entra na interface nem como arquivo:** nada de logo ou mascote no repositório, e o título da
  tela é genérico. A marca de cada instalação vem do `.env` (`BRAND_NAME` e `BRAND_DIR`, em `src/brand.js`). O nome
  genérico está no `DEFAULT_BRAND` e no `public/index.html`, e os dois têm de ser iguais. O repositório se chama
  claude-stats, e nome de produto em texto, para dizer com o que o projeto funciona, pode.

## Commits

Assunto em português, frase que descreve o resultado, sem prefixo (`feat:`, `fix:`). Veja `git log`.

## `docs/plans` e `docs/specs`

São 100% operacionais e ficam fora do git (estão no `.gitignore`): plano de implementação, spec de trabalho, rascunho
de sessão. Valem enquanto a implementação acontece; depois disso nada ali é fonte de consulta.

- **Teste dos 6 meses:** o que ainda vai ser útil daqui a 6 meses não mora em `docs/plans` nem em `docs/specs`.
  Contrato, decisão de arquitetura e o porquê dela, o que ficou fora do escopo de propósito e comportamento
  descoberto de ferramenta de fora (formato de arquivo do Claude Code, do Desktop, do claude-swap, saída do
  `/usage`) vão para o `README.md` ou para um `.md` versionado em `docs/` com nome de assunto (`docs/contas.md`, não
  `docs/2026-11-06-contas.md`), escrito para quem chega depois.
- **Antes do commit** que entrega a implementação, esse conteúdo já foi para o doc versionado, no mesmo commit.
- **Logo depois do commit**, apague o spec e o plano do que ele implementou. Spec ou plano que cobre vários commits
  sai depois do commit que fecha o último pedaço. Não se consolida, não se marca checkbox retroativo, não se guarda
  histórico deles.
- Passo a passo, checklist, relatório de review e contagem de testes não passam no teste: morrem com o plano.
- Este arquivo e o README nunca mandam ler nada em `docs/plans/` ou `docs/specs/`.
