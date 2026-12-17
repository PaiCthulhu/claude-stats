# claude-stats

Dashboard local de consumo da assinatura do Claude, a partir do Claude Code. Mostra por dia, por semana (na janela
de reset da assinatura) e por mês quantos tokens foram gastos, ao lado do **% oficial do limite semanal**, que a
Anthropic mostra mas não guarda em histórico.

Um processo Node só faz três coisas:

1. importa os transcripts do Claude Code para um SQLite próprio, de forma incremental, e o histórico continua no
   banco mesmo que o transcript seja apagado depois;
2. guarda as leituras do % oficial que a statusline e o Claude Desktop deixam no disco e, **se você ligar**, lê o %
   sozinho a cada 15 minutos ([Leitura do % do limite](#leitura-do--do-limite));
3. serve o dashboard em `127.0.0.1`, numa página só com duas abas: o calendário do mês e a linha do tempo
   (`/?tab=timeline`; o antigo `/details` redireciona para ela).

No topo, a faixa **Semana atual** mostra o % do limite semanal como destaque, com um medidor cujo traço marca quanto
da semana já passou, e ao lado os tokens, a comparação com a semana passada e o US$. A chave **Tokens** da barra
escolhe se a tela mostra os Tokens de Assinatura ou os Tokens Totais (ver [Os números](#os-números)). No calendário, clicar no título
do mês abre um seletor de mês, e clicar na célula de uma semana abre no painel lateral os números dela, do reset ao
reset, com a divisão por modelo.

A interface usa a fonte Archivo, servida do próprio projeto em `public/fonts/` (sem rede externa), sob a licença SIL
Open Font License; o texto da licença está em `public/fonts/OFL.txt`.

**Não oficial.** Projeto pessoal, sem vínculo, apoio ou patrocínio da Anthropic, da OpenAI ou de qualquer outra empresa
citada aqui. Claude, Claude Code, Codex e os demais nomes são marcas dos seus donos e aparecem só para dizer com o que
o projeto funciona.

## A marca é sua

O repositório não traz logo nem mascote de ninguém: a tela sai de fábrica com um nome qualquer e um ícone de barrinhas.
Para deixar com a cara da IA do seu coração, duas variáveis do `.env`:

```sh
BRAND_NAME=<coloque aqui a marca da sua IA favorita>
BRAND_DIR=data/marca
```

| O quê | Onde aparece | Sem ele |
|---|---|---|
| `BRAND_NAME` | título da aba e topo da tela | `claudio-stats` |
| `<BRAND_DIR>/icone.svg` | favicon e topo da tela | as barrinhas |
| `<BRAND_DIR>/claude.svg` e `codex.svg` | [barras do herdr](#barras-de-uso-no-herdr) | só o nome do produto |

Relativo, o `BRAND_DIR` parte da raiz do projeto, e `data/` já está fora do git. Mudou o `.env`, reinicie o serviço;
trocou só o `icone.svg`, basta recarregar a página. O que você põe na sua máquina fica nela: antes de redistribuir uma
cópia com a marca de alguém, leia as regras de uso dessa marca.

## Instalação

O caso mais simples, uma conta e nenhuma ferramenta extra, só precisa do `.env` e do `accounts.json`. O resto é
opcional e o serviço sobe sem ele: claude-swap, segunda pasta do Claude Code, Claude Desktop, statusline, Codex e
herdr. Foi feito e testado no Windows. No macOS e no Linux, nada do caso de uma conta depende do Windows, mas o
serviço nunca rodou lá.

**Requisitos**

- Node 26 ou mais novo (`node --version`). Não há dependências npm, então não há `npm install`.
- Claude Code logado na conta que você quer acompanhar.

**1. `.env`.** Copie `.env.example` para `.env` e preencha as duas obrigatórias, com caminho absoluto e sem `~`:

| Variável | Windows | macOS / Linux |
|---|---|---|
| `PORT` | qualquer porta livre | igual |
| `CLAUDE_DIR` | `C:\Users\<você>\.claude` | `/Users/<você>/.claude` ou `/home/<você>/.claude` |

As outras variáveis do `.env.example` ficam comentadas até você precisar delas ([Configuração](#configuração)).

**2. `accounts.json`.** Copie `accounts.example.json` para `accounts.json`. É ele que diz ao serviço o plano da conta
e quando a semana dela zera: sem ele os tokens aparecem, mas o % do limite não. Os dados da conta estão no
`.claude.json` do Claude Code, e este comando mostra só os que interessam:

```sh
node -e "const o=JSON.parse(require('fs').readFileSync(require('os').homedir()+'/.claude.json','utf8')).oauthAccount;console.log({email:o.emailAddress,orgUuid:o.organizationUuid,accountUuid:o.accountUuid,tier:o.organizationRateLimitTier,plano:o.planDisplayName})"
```

| Campo do `accounts.json` | O que pôr |
|---|---|
| `id`, `label` | O `id` vai na URL (`?conta=pessoal`): letras, números, `-` e `_`. O `label` é o nome no seletor |
| `match.email`, `match.orgUuid`, `match.accountUuid` | `email`, `orgUuid` e `accountUuid` do comando |
| `weekReset` | Dia e hora em que o limite semanal zera, no fuso do `config.json`. O `/usage` do Claude Code mostra ("Resets ..."). `weekday` vai de 1 (segunda) a 7 (domingo); `time` em `HH:MM` |
| `plans[0].name` | O nome do plano, livre (o `plano` do comando serve). Separa a calibração do % estimado quando o plano muda |
| `plans[0].tier` | O `tier` do comando. Opcional: quando ele muda, a barra de status avisa que o plano pode ter mudado |
| `plans[0].from`, `to` | `null` nos dois: o plano vale desde sempre e continua. A troca de plano está em [Configuração](#configuração) |

Errou o `weekReset`? Com a leitura do % ligada, a barra de status avisa que o reset lido diverge do `accounts.json`.

**3. Fuso.** O `config.json` vem com `America/Sao_Paulo`. Fora desse fuso, troque o `timezone` por outro fuso IANA
(`Europe/Lisbon`, `America/New_York`). O resto do arquivo é regra de cálculo e não precisa mudar.

**4. Rodar.**

```sh
npm test     # opcional: confere que o Node dá conta
npm start
```

Abra `http://127.0.0.1:<PORT>`. A primeira importação lê todo o histórico de transcripts e pode levar alguns minutos;
a tela mostra o progresso. Para deixar o serviço sempre de pé, veja [Como serviço no PM2](#como-serviço-no-pm2).

Assim, o serviço só lê arquivos da sua máquina. O % do limite é o próximo passo, e é opcional.

### Leitura do % do limite

De fábrica, o serviço não chama o `claude` nem fala com a Anthropic. O % vem do que outras ferramentas já deixaram no
disco: a [statusline](#barras-de-uso-no-herdr), enquanto há sessão aberta, e o histórico do Claude Desktop
(`DESKTOP_USAGE_FILE`). Sem nenhuma das duas, a tela mostra os tokens e o US$, e o % fica em "—".

Dá para ligar uma leitura própria: a cada 15 minutos o serviço roda `claude -p /usage`, e o % fica completo mesmo com o
Claude Code fechado.

> **Zona cinzenta em conta pessoal.** Os [Termos de Consumidor](https://www.anthropic.com/legal/consumer-terms) da
> Anthropic, que valem para Free, Pro, Max e Ultra, proíbem acessar os serviços por meio automatizado (bot, script),
> salvo com API key ou onde ela permita explicitamente (seção 3, conferido em 12/2026). O serviço roda o CLI oficial, sem
> modificação, no seu próprio login, e não envia nem guarda credencial. Mesmo assim, nenhuma página que encontramos diz
> que uma leitura agendada está liberada. Leia os termos e decida: a conta e o risco são seus.

Para ligar, ponha no `.env` e reinicie o serviço:

```sh
USAGE_PROBE=on
CLAUDE_EXE=<caminho absoluto do claude>
```

| Sistema | `CLAUDE_EXE` na instalação nativa |
|---|---|
| Windows | `C:\Users\<você>\.local\bin\claude.exe` |
| macOS / Linux | `/Users/<você>/.local/bin/claude` ou `/home/<você>/.local/bin/claude` |

Precisa ser o binário de verdade, porque o serviço o roda sem shell: o `claude.cmd` que o npm cria não serve. Se ele
estiver em outro lugar, `where.exe claude` (Windows, use o que termina em `.exe`) ou `which claude` mostra onde. Para
desligar, apague a linha ou use `USAGE_PROBE=off`, e reinicie; as leituras já feitas continuam no banco.

Com a leitura ligada, uma troca de conta do claude-swap é percebida no log dele, e o serviço lê de novo em uns 5
segundos, sem esperar o ciclo. O `/usage` é um comando local do CLI e não chama o modelo, então não gasta cota. Se uma
versão futura do CLI mudar isso, o disjuntor suspende a leitura na primeira saída fora do formato e a tela avisa
([De onde vêm os dados](#de-onde-vêm-os-dados)). Antes de liberar, confira a saída à mão no PowerShell, no cmd ou no
terminal do macOS/Linux, nunca no Git Bash: lá o `/usage` vira um caminho de arquivo e vai para o modelo.

### Extras

- **% sem ligar a leitura própria, ou entre uma leitura e outra:** a statusline do Claude Code gravando os limites
  ([Statusline](#barras-de-uso-no-herdr)).
- **% de antes de o serviço existir:** o histórico do Claude Desktop (`DESKTOP_USAGE_FILE`).
- **Mais de uma conta no Claude Code:** uma entrada por conta no `accounts.json`, e opcionalmente o claude-swap e a
  segunda pasta ([Contas](#contas)).
- **Conta de API:** entrada `"type": "api"` no `accounts.json` ([Configuração](#configuração)).
- **Barras no herdr:** [Barras de uso no herdr](#barras-de-uso-no-herdr).

## Os números

Cada **resposta** do modelo (`message.id` no transcript) é contada uma vez, mesmo quando aparece em várias linhas
(raciocínio, texto e ferramenta repetem o mesmo `usage`).

| Número | Definição |
|---|---|
| **Tokens de Assinatura** | `m × (input + output + cache_creation + w × cache_read)`, com `w` (`cacheReadWeight`, padrão 0,025) e `m`, o peso do modelo (`modelWeights`; 1 para modelo fora da tabela), em `config.json` |
| **Tokens de Assinatura da API key e da Todas** | a API key não tem assinatura: os Tokens de Assinatura dela são um equivalente, com `m = 1` e a leitura de cache por `k`, a razão entre o preço da leitura de cache e o da entrada do modelo em `config.json` (5% no Opus 5.5 e no Sonnet 5.5), ou `w` se o modelo não tem preço. Vale na visão da API key e na parte dela na Todas, que soma, por resposta, cada parte com o seu peso |
| **Tokens Totais** | os quatro campos a 100%, sem peso: o gasto bruto |
| **Estatístico** | a soma por linha do transcript, sem deduplicar, que é o que o `/stats` do CLI mostra (fica bem acima dos outros dois) |
| **US$ estimado** | preço de lista da API por modelo (tabela em `config.json`, com fonte e data) |

**A chave Tokens de Assinatura / Tokens Totais**, na barra do topo, escolhe qual dos dois a tela mostra e fica na URL
(`?tokens=totais`; sem ela, os de Assinatura). Ela vale para todo número de tokens da tela: o topo e a comparação com a
semana passada, o número e a cor do calendário, o painel do dia e da semana (por conta, por modelo e por tipo de
token) e os gráficos da linha do tempo. O outro tipo aparece ao lado como número secundário, e a tabela da linha do
tempo mostra os dois. A chave não muda o %, o % estimado (sempre calculado pelos Tokens de Assinatura), o US$ nem o
estatístico. Os Tokens de Assinatura servem para comparar com o % do limite; os Tokens Totais dizem quanto foi gasto
de fato, por conta e, na Todas, somado.

**Por que a API key desconta o cache pelo preço.** A API key lê muito cache: num ciclo medido, 94% dos Tokens Totais
eram leitura de cache, e com `k` sobrou cerca de um décimo deles. A 100% ela dominaria a soma da Todas e as cores do
calendário. O limite da API key é em dólar (o crédito de US$ 200 do Ultra), então a razão de preço do modelo é o peso
natural dela, assim como o `w` calibrado é o da assinatura. A tela avisa, num tooltip, que os Tokens de Assinatura da
API key são um equivalente.

O `w` padrão saiu de uma calibração contra o % oficial. Nos trechos entre duas leituras em que o % subiu, ele foi
o peso que melhor previu o aumento a partir dos tokens, nos dois planos: o erro ficou mínimo entre 0,02 e 0,03 e
cresce dos dois lados. Para o limite, a leitura de cache custa quase nada. Com outro padrão de uso, vale refazer a
conta. A linha do tempo põe os tokens e o % lado a lado, e o rodapé mostra o erro médio da taxa atual.

O **peso do modelo** (`m`) existe porque o limite não gasta igual com todo modelo. Um token do Fable 5.2 gasta do
limite semanal umas 3,5 vezes o que gasta um do Opus 5.5 ou do Sonnet 5.5, que ficam em 1 (na API o Fable custa 2
vezes o Opus). Com ele, os Tokens de Assinatura são tokens equivalentes aos de um modelo de peso 1, e o mesmo número
de tokens vale o mesmo % qualquer que seja o modelo. O painel do dia mostra o peso ao lado do modelo e, na tabela por
tipo de token, quanto ele acrescentou.

- **De onde saiu o 3,5.** Da semana de 07/12/2026, a primeira com Fable 5.2, em duas contas: no ajuste do % oficial
  contra os tokens de cada modelo, o Fable saiu entre 3,3 e 4,1 vezes o Opus, conforme a conta e o trecho ajustado.
  Entre 2,5 e 4,5, o 3,5 foi o que deixou menor o erro médio da taxa do % estimado nos dois planos (de 21% para 11%
  no Ultra e de 14% para 9% no Max).
- **Sonnet 5.5** passou pelo mesmo teste e fica em 1: o erro é mínimo entre 0,9 e 1.
- **Modelo novo** entra com peso 1 até alguém medir. O sinal de que falta peso é o erro da taxa no rodapé subir depois
  que o modelo passa a ser usado.

O **% oficial** de um período é a soma dos aumentos entre leituras consecutivas. O % zera no reset da semana, na troca
de plano (menos na marcada com `pctContinues`, ver [Contas](#contas)) e quando a Anthropic zera o limite no meio da
semana. Nos três casos a primeira leitura depois conta inteira, porque o % recomeçou do zero. No meio da semana o reset
só aparece como uma queda: uma de `pct.minDropToRebase` pontos ou mais (`config.json`) conta como reset, e a leitura
vale inteira como o uso desde a anterior
([detalhes](docs/ferramentas-externas.md#reset-do-limite-no-meio-da-janela)). A exceção é a **redefinição do Fable**,
que zera a barra semanal do Fable e devolve ao % geral só a parte do Fable: o resto do uso da semana continua valendo,
então a leitura depois dela fixa a base nova e não soma nada. Ela é reconhecida pela barra do Fable que o probe lê: a
barra caiu junto, e o % geral não caiu mais do que ela
([detalhes](docs/ferramentas-externas.md#redefinição-do-fable)). Por isso a soma da semana pode passar bem do % que o
topo mostra: 70% usados, 50 devolvidos e mais 37 usados dão 107% somados com a barra em 57%.
Queda menor é oscilação: a base fica onde estava e a próxima subida só conta o que passar dela. Dia e mês usam a
mesma regra ("% do limite semanal, somado"). Período que cruza uma troca de plano mostra cada plano separado, com
"(misto)", porque 70% de um plano não é 70% de outro. Pelo mesmo motivo, o período de um plano só que não é o plano
atual da conta leva o plano entre parênteses ("94% (Max)"), no calendário, no painel e na tabela da linha do tempo.

- Período **sem nenhuma leitura** do % mostra o **% estimado**, com "≈" (ver abaixo), ou "—" quando não dá para
  estimar. "0%" quer dizer que houve leitura e o % não subiu.
- **Semana com leitura parcial**, em que a leitura parou antes do fim: mostra o lido mais o % estimado do que falta, com
  "≈". Vale na visão da conta e na Todas (célula do calendário, painel e linha do tempo por semana), e o tooltip diz o
  oficial e a hora da última leitura. Dentro da semana o % é um contador, então um buraco no meio se corrige na leitura
  seguinte; o que se perde é só o que vem depois da última, até o reset ou até agora.
  - Só entra se passa mais de 1 h entre a última leitura e o fim, e se a soma muda o número na tela. O intervalo normal
    entre leituras não marca nada.
  - A soma para em 100%: dali em diante o uso é extra.
  - Plano que zera o % tem o seu próprio fim, na troca. O que continua o do anterior (`pctContinues`) não tem: a leitura
    seguinte já inclui o que veio antes. Trecho de plano sem taxa não entra, e a semana fica só com o que foi lido.
  - O topo continua na última leitura oficial. Dia e mês também não mudam.
- O aumento é atribuído ao período da leitura que o registrou. Quando a primeira leitura de um período vem depois de
  uma lacuna que começou antes dele, esse aumento pode incluir uso de antes. O período ganha então a marca "inclui
  aumento de antes do período": o texto no painel do dia e a seta ← na tabela de detalhes. Ex.: sem leitura numa
  quarta, a primeira leitura de quinta soma o que foi gasto desde a última leitura de terça.
- Na virada da semana e na troca de plano (menos a marcada com `pctContinues`) o % recomeça do zero, então a
  primeira leitura depois delas conta inteira.

O **% estimado** preenche os períodos sem leitura (antes da primeira leitura e nos buracos entre leituras) e o fim da
semana com leitura parcial. É calculado
como Tokens de Assinatura do período × a taxa do plano, e a taxa sai das próprias leituras:

- **Janelas de calibração:** trechos entre duas leituras em que o % subiu pelo menos `pct.estimate.minRise` pontos.
  A janela recomeça na virada da semana, na troca de plano, quando o % cai e quando o uso extra sobe, porque nesses
  casos o aumento deixa de medir o uso do trecho.
- **Taxa do plano:** soma dos aumentos ÷ soma dos Tokens de Assinatura das janelas, sem as respostas por API key. Plano
  com menos de `pct.estimate.minWindows` janelas fica sem taxa, e os períodos dele ficam com "—". A taxa é refeita
  sozinha quando chegam leituras novas.
- **Na tela:**
  - no calendário, na tabela e no painel lateral, o valor vem com "≈", sublinhado e com explicação no tooltip;
  - no gráfico, é uma linha pontilhada que encosta no % oficial dos dois lados do buraco, com interruptor próprio;
  - o rodapé mostra quantos tokens fazem 1% em cada plano, em quantas janelas e com que erro médio.
- **Escopo:** a estimativa converte só os tokens do Claude Code desta máquina. O que foi gasto em outro lugar entra
  na taxa, porque o % oficial vê a conta toda, mas não entra no período estimado.

**Tempo:** tudo é guardado em UTC e mostrado no fuso de `config.json` (`timezone`). O dia é o dia civil. A semana
vai do reset ao reset (o `weekReset` de cada conta, no `accounts.json`; o do `config.json` vale para conta sem
cadastro), então, com reset na segunda 08:00, o uso da madrugada de segunda entra na semana anterior. A visão API key
e a Todas não têm reset: a semana delas vai de domingo a sábado.

## Contas

Os números são separados por **visão**: cada conta claude.ai usada no Claude Code desta máquina e, à parte, as
respostas cobradas por API key. O seletor no topo escolhe a visão; a escolha fica na URL (`?conta=<id>`) e, sem ela, a
tela abre na conta ativa. Com duas ou mais visões, a primeira opção é **Todas as contas** (`?conta=todas`). Ela nunca é
a abertura padrão: sem `?conta`, a tela continua na conta ativa.

- **Qual conta fez o quê.** A conta sai da organização da credencial em uso, que o Claude Code grava no transcript
  (linha `credential_org`, [detalhes](docs/ferramentas-externas.md)) e é casada com o `orgUuid` do `accounts.json`. Ela
  vale para as respostas seguintes do mesmo arquivo e vem antes de tudo o que está abaixo, menos da API key. O resto,
  sem essa linha (CLI antigo) ou de organização que o `accounts.json` não tem em uma conta só, sai de uma linha do tempo de trocas
  (`data/account-history.jsonl`), alimentada pelo log do [claude-swap](https://github.com/PaiCthulhu/claude-swap)
  (`history.jsonl`, horário exato) e conferida a cada ciclo contra o `oauthAccount` do `.claude.json`, que pega uma
  troca feita por fora dele (`/login`), com horário aproximado: a resposta vai para a conta ativa no horário dela,
  salvo as da segunda pasta (abaixo). O banco anterior a essa regra é corrigido uma vez, na primeira importação, relendo
  os transcripts que ainda existem; a resposta cujo arquivo já foi apagado segue a regra antiga.
- **Respostas da side.** A segunda pasta (`CLAUDE_SIDE_DIR`) compartilha os transcripts com a principal. Com a
  organização no transcript, a resposta vai para a conta dela como qualquer outra. Sem ela, o arquivo não diz de qual
  pasta veio, e vale a janela: quem roda lá grava as janelas da sessão em
  `<side>/side-sessions/<id>.json` (`{ "windows": [{ "from": <ms>, "to": <ms> }] }`): o `claude-side -p` ao terminar, e a
  statusline durante a sessão. Resposta dentro de uma janela, com 2 minutos de folga nas pontas porque a statusline
  grava depois da resposta, vai para a conta que o `side-history.jsonl` (ao lado do log do claude-swap) diz estar na
  side naquele horário. O resto segue a linha do tempo. A janela tem buracos (a statusline não roda enquanto a sessão só
  espera um subagente), por isso ela é a segunda opção. Como a janela costuma chegar depois
  da resposta, a sessão cuja janela mudou é reatribuída no ciclo seguinte (`meta.attrSideKeys`), e a que perdeu o
  arquivo volta para a regra normal. Arquivo ou janela inválidos são pulados. Sem `side-history.jsonl`, ou com uma conta
  fora do `accounts.json`, a resposta segue a regra da principal.
- **% por conta.** Leitura do probe fica com a conta lida na hora (e é descartada se a conta trocou durante a
  leitura). Leitura do Desktop vai pelo `org` que ela traz. Cada conta tem o próprio plano, o próprio reset semanal
  e a própria série de %; nada de uma conta entra no % da outra.
- **Planos.** Troca de plano em que o % zerou (a regra padrão) e troca em que ele continuou (`pctContinues`) são
  tratadas cada uma do seu jeito. A primeira leitura de uma conta cujo plano
  começou na mesma semana conta inteira desde o início do plano.
- **Calibração do % estimado.** As janelas são calculadas na série de cada conta e só valem quando a conta estava
  ativa no Claude Code o trecho todo (senão o % sobe com uso de fora sem os tokens daqui). A taxa junta as janelas
  de todas as contas do mesmo plano.
- **Sessão de 5h.** Quando a conta tem esse limite, o topo mostra o % da sessão e a hora em que ela zera.
- **API key.** Visão própria, com os tokens (os Totais ou os de Assinatura equivalentes, pela chave do topo) e o US$,
  que ali é o que foi cobrado; não tem o % do limite. A
  semana é de domingo a sábado, como na Todas. O rótulo da visão é o `label` da conta de API (padrão "API key").
  - **Ciclo do crédito.** Com a conta de API no `accounts.json` (ver [Configuração](#configuração)), a visão segue o
    crédito mensal do Console. O ciclo vai do dia e hora do `cycle` de um mês ao do mês seguinte. O crédito de um
    ciclo é o período de `credits` vigente no início dele; ciclo sem crédito fica sem barra.
  - **% do crédito** de um período é o US$ dele ÷ o crédito vigente no início do período. Pode passar de 100%.
  - **Topo:** "Ciclo atual", com a barra do US$ sobre o crédito, o % do crédito, o traço do quanto do ciclo já passou
    e a data em que ele renova. A partir de 100% a barra leva "esgotado" e a linha de quanto passou do crédito. À direita, os tokens
    do ciclo e o US$ contra o ciclo passado no mesmo ponto.
  - **Calendário:** continua no mês civil, com linhas de domingo a sábado e sem coluna de reset. O dia em que um
    ciclo começa, no fuso de exibição, ganha a marca "início do ciclo do crédito", com o instante exato no tooltip; com
    o ciclo às 00:00 UTC e a tela num fuso a oeste de UTC, esse dia é a véspera. A célula da semana mostra o % do crédito com o medidor; o dia o mostra no
    tooltip; o painel, nos dois.
  - **Linha do tempo:** na granularidade mês, cada ponto é um ciclo (rótulo "18/out") e o botão vira "ciclo".
  - Sem a conta de API, a visão fica como antes: sem ciclo, sem crédito e sem barra.
- **Visão Todas.** Soma tudo: todas as contas claude.ai e a API key, em tokens, US$, modelos, tipos de token e
  sessões. Respostas sem conta atribuída ficam de fora, para a Todas ser igual à soma das partes. A exceção são as
  sessões, contadas uma vez cada: uma sessão que atravessa uma troca de conta conta uma vez, então o número pode ser
  menor que a soma das visões. Os Tokens de Assinatura dela são os da tabela de [Os números](#os-números), cada parte com o seu peso.
  - **Semana de domingo a sábado** (domingo 00:00 a domingo 00:00, no fuso do `config.json`), igual para todas as
    contas, sem depender do reset de nenhuma delas. Vale para a coluna de semana do calendário, o painel da semana,
    a granularidade semana da linha do tempo e o topo.
  - **O % nunca é somado entre contas**, porque 15% de um plano não é 15% de outro. Cada conta aparece com o seu,
    lado a lado. No dia e no mês, é o quanto subiu no período, pela mesma regra das visões de conta (no mês, a média
    por semana de cada plano). Onde não há leitura, a conta mostra o "≈" estimado dela. Como nas visões de conta, o
    período de um plano só que não é o plano atual da conta leva o plano entre parênteses, e o que cruza uma troca de
    plano leva "(misto)". A API key nunca tem %.
  - **Na semana, o % de cada conta é o do ciclo dela (de reset a reset) que começou naquela semana**, inteiro, mesmo
    quando ele passa do sábado: é o mesmo número da semana na visão da conta. Com a semana dom–sáb, o % juntaria o fim
    de um ciclo com o começo do outro e as semanas não se comparariam. Vale na célula do calendário, no painel da semana
    e na linha do tempo por semana, também para o "≈" (que sai dos tokens do ciclo, e cobre o ciclo lido só em parte), o
    plano e o aviso de lacuna. A
    semana em que o ciclo ainda não começou mostra "—", e a do ciclo em curso mostra o que ele já gastou. Tokens, US$ e
    uso extra continuam de domingo a sábado, então a tela diz a que ciclo o % se refere: no tooltip do calendário e da
    tabela, e por extenso no painel.
  - **Topo:** cada conta com a sua semana atual (último %, medidor com o traço do "agora", quando a semana dela zera,
    sessão de 5h e uso extra). Com conta de API, uma linha dela depois das contas, com o ciclo atual: barra do
    crédito, quando renova e "US$ X de US$ Y". Os números de tokens, à direita, são os da semana dom–sáb somada.
  - **Calendário e painel:** células com os números somados; a célula da semana traz uma linha de % por conta; o
    painel tem a seção "Por conta" (tokens, US$ e %).
  - **Uso extra:** a marca do calendário e da tabela, a dica do gráfico e o aviso do painel dizem de qual conta é.
  - **Linha do tempo:** uma métrica por vez (tokens, na métrica da chave do topo, estatístico, US$ ou %), com uma linha por visão. Em
    "%", só as contas, com o estimado tracejado. No modo dia com "%", uma coluna por conta lado a lado, sem a linha
    de acumulado da semana (ele só faz sentido dentro do reset de cada conta, na visão dela); no dia em que uma conta
    troca de plano, os planos dela se empilham na coluna dela, como na visão da conta. As três primeiras
    partes têm cor própria; da quarta em diante a linha é cinza.

## De onde vêm os dados

O comportamento observado dessas ferramentas, que explica várias escolhas do código (retenção do Desktop, quem
regrava o `stats-cache.json`, por que a conta fora de uso só tem leitura do % pela segunda pasta), está em
[docs/ferramentas-externas.md](docs/ferramentas-externas.md).

- **Transcripts** em `<CLAUDE_DIR>/projects/**/*.jsonl`, incluindo subagentes, lidos por offset de byte. A releitura
  é idempotente.
- **`stats-cache.json`** do CLI, só como referência do estatístico (as datas dele são UTC). Ele marca o dia como
  "histórico incompleto" quando o cache tem mais do que os transcripts que sobraram.
- **Histórico de % do Claude Desktop** (`plan-usage-history.json`, opcional), importado e mesclado com as leituras
  próprias.
- **Leitura própria do %** (o probe), só com `USAGE_PROBE=on` ([Leitura do % do limite](#leitura-do--do-limite)):
  `claude -p /usage --output-format text --no-session-persistence`, a cada 15 minutos.
  - O argv é fixo e o spawn é sem shell: se o argumento chegar alterado ao `claude`, ele vira uma mensagem para o
    modelo e gasta cota.
  - Roda numa pasta enxuta (`data/probe/.claude/settings.json`, gerada sozinha), sem hooks, conectores, memória ou
    plugins do usuário.
  - O ambiente do serviço chega ao `claude` sem `CLAUDECODE` e `CLAUDE_CODE_*`, e o da leitura da principal também sem
    `CLAUDE_CONFIG_DIR`. O serviço reiniciado de dentro de uma sessão do Claude Code (`pm2 restart --update-env`) herda
    as variáveis dela, e com o `CLAUDE_CONFIG_DIR` de uma sessão na side a leitura da principal seria da conta da side,
    gravada como a da principal.
  - **Disjuntor.** Se o `claude` sair com código 0 mas a saída não tiver o formato esperado, a leitura é
    **suspensa**. Esse é o sinal de que uma versão nova do CLI pode ter deixado de tratar `/usage` como comando
    local e passado a mandá-lo ao modelo, o que gastaria cota a cada 15 minutos. Há um disjuntor por pasta do Claude
    (`meta.probeHalted` na principal, `meta.probeHaltedSide` na side): uma não para a leitura da outra, e o custo de um
    CLI que mudou é de uma leitura por pasta. A suspensão fica gravada no banco e sobrevive a restart. A tela mostra um
    aviso no topo com a pasta, o motivo e o botão "retomar leitura do %", que chama `POST /api/probe/resume` e solta as
    duas. As [barras do herdr](#barras-de-uso-no-herdr) mostram qual pasta parou e desde quando. Antes de liberar,
    confira a saída de `claude -p /usage` à mão, no PowerShell ou no cmd: no Git Bash o argumento vira caminho e gasta
    cota ([detalhes](docs/ferramentas-externas.md)). Código diferente de 0, timeout, falha ao iniciar o processo e a saída
    local do `/usage` sem as linhas de limite (reconhecida pelo texto exato) não suspendem: a leitura só espera o
    próximo ciclo.
  - **Conta da side.** Com a segunda pasta do Claude Code (`CLAUDE_SIDE_DIR`), logo depois da leitura da principal
    roda uma segunda, com o mesmo argv e `CLAUDE_CONFIG_DIR` apontando para a side, e a amostra fica com a conta
    dela. Nenhum processo é iniciado se a side estiver deslogada (sem `.claude.json` com identidade ou sem
    `refreshToken` no `.credentials.json`; o valor só é comparado em memória com o da principal, e nunca é guardado nem
    logado), se estiver com a mesma conta ou mesma chave da principal, se a conta dela não estiver no `accounts.json` ou
    se o disjuntor dela estiver ligado. Sem login, a saída sairia fora do padrão e suspenderia a leitura da side.
    Com a mesma conta ou a mesma chave, a leitura poderia renovar o token, e como ele rotaciona, mataria a cópia da
    principal: ela é pulada, com o aviso `conta da side: mesma conta da principal, leitura pulada`. Falha na side aparece
    como aviso `conta da side: ...` e fica em `meta.lastSideProbeError`; o erro da principal (`meta.lastProbeError`) não
    é afetado. Se a conta da side trocar durante a leitura, a amostra é descartada.
- **Leituras da statusline**, a cada importação: o % semanal que as sessões abertas, nas duas pastas, gravam em
  `usage-limits/<sessão>.json` (ver [Barras de uso no herdr](#barras-de-uso-no-herdr)). É a segunda fonte, independente
  do probe, e cobre o trecho em que ele está parado, se havia sessão aberta.
  - Vai para a conta cujo reset semanal bate com o `resets_at` do arquivo, na semana que termina nele. Sem conta, com
    duas no mesmo horário ou com o arquivo regravado depois desse reset, é ignorada.
  - A data do arquivo é a da última mudança de qualquer valor dele. Com a janela de 5h no arquivo, e ainda correndo na
    data dele, a mudança veio de uma resposta e a data é a da leitura. Sem ela (ou com ela já vencida), pode ser a
    regravação de uma sessão parada cuja janela de 5h venceu, com um % semanal antigo e data nova
    ([detalhes](docs/ferramentas-externas.md)). No Ultra a janela de 5h nunca vem. Por isso só entra o valor que passa
    do maior até aquela hora, e ele é um piso do %:
    - **com a janela de 5h**, o maior desde a última queda de `pct.minDropToRebase` pontos ou mais numa leitura do
      probe ou do Desktop. É a queda em que o % oficial troca de base: um reset do limite pela Anthropic no meio da
      semana, uma redefinição do Fable ou uma troca de plano que zera o %;
    - **sem ela**, o maior da semana inteira, que um valor antigo nunca passa, e só até a primeira dessas quedas.
      Depois da queda, a regravação pode trazer um % lido antes dela que o banco nunca viu e que por isso passa do
      maior. Então essa leitura deixa de contar até o fim da semana, que fica com o probe e o Desktop. Na conta Ultra,
      que nunca tem a janela de 5h, isso vale para toda a statusline dela. A leitura é gravada com `stale = 1`, e a
      regra vale de novo quando a queda chega depois dela (o Desktop é importado depois da statusline).
  - Como a hora pode ser mais tarde que a da leitura, essas leituras contam no % oficial, mas não calibram a taxa do %
    estimado.
  - Cada sessão tem um arquivo só, com o último valor. O que não foi gravado no banco a tempo se perde.

As fontes são importadas uma a uma. Erro no `stats-cache.json`, no histórico do Desktop ou nas leituras da statusline
**não bloqueia a tela**:
aparece na barra de status (passe o mouse para ver a mensagem) e o resto segue normal. Amostra malformada no
histórico do Desktop é pulada e contada, sem descartar o arquivo. Só um erro nos transcripts, a fonte principal,
conta como "erro na importação". Se a primeira importação falhar, a tela sai do "importando" e mostra o erro.

**Fica de fora da contagem de tokens:**

- **respostas cobradas por API key** (`claude --bare -p` com chave de API). Cada resposta é identificada pela
  `api-request` que a gerou (o `requestRef` da linha `assistant` aponta para o `id` da `api-request`): sem o beta
  OAuth na requisição, a resposta é por chave. Uma sessão pode misturar chave e OAuth, por isso a classificação é
  por resposta e não por sessão. A sessão só vale como recurso, para a resposta antiga que não tem esse elo. Elas
  têm visão própria no seletor. A identificação depende das linhas `type: "api-request"` dos transcripts, que só
  existem nas versões recentes do Claude Code: resposta antiga sem essa linha conta como assinatura;
- **o Cowork e os chats do claude.ai**.

O % oficial, por outro lado, cobre a conta toda: chats, Cowork, celular, outras máquinas. Por isso a comparação
entre tokens e % é aproximada por natureza.

## Barras de uso no herdr

O mod `barras-uso` (`herdr/mod/barras-uso/`) mostra no rodapé da lateral do [herdr](https://herdr.dev) o uso de cada
conta do Claude e do Codex: a janela de 5h, quando a conta tem, e a semanal, com o % e a hora em que zera. A barra fica
âmbar a partir de 70% e vermelha a partir de 90%. Com o serviço parado, o bloco mostra "offline". A conta de API fica
de fora.

As contas do Claude ficam sob um título "Claude", com o ícone dele se houver; o Codex leva o ícone na própria linha.
Em geral, conta cujo rótulo difere do nome do produto fica sob um título com esse nome. Com a lateral estreita (menos
de 160 px) sobram só as barras, sem título nem ícone, e o aviso de leitura parada vira um círculo âmbar com "!". O mod
não traz os ícones: a instalação copia o `claude.svg` e o `codex.svg` do `BRAND_DIR`, se existirem
([A marca é sua](#a-marca-é-sua)), e sem eles fica só o nome. O SVG precisa de largura e altura em pixels.

**Leitura parada.** Com a leitura do % suspensa pelo disjuntor, aparece logo abaixo do título "Claude" uma linha âmbar
como "leitura parada · side · 24/11 18:48". Com as duas pastas paradas continua uma linha só, com a data da que parou
primeiro, e o tooltip traz a data de cada uma. Libera-se no dashboard: a barra não tem botão, porque antes é preciso
conferir a saída do `/usage`. O aviso vem de `probeHalts` (`{ where, t }` por pasta parada, do `GET /api/bars`), lido da
meta a cada pedido: sobrevive a restart e some na liberação. Serviço antigo, sem o campo, é como nenhuma pasta parada.
Leitura velha por outro motivo (o probe falhando sem armar o disjuntor, por exemplo) não tem aviso.

O mod só desenha. Os dados vêm de `GET /api/bars`:

- **Claude.** Para cada janela vale o maior % lido desde a última queda, entre a última leitura do banco (probe ou
  Desktop) e o que as sessões abertas repassam pela statusline. Na semanal entra também a semana da conta no banco
  (probe, Desktop e statusline gravada), que é onde se vê a queda. Queda é uma leitura do probe ou do
  Desktop `pct.minDropToRebase` pontos ou mais abaixo do maior: a Anthropic às vezes zera o limite no meio da janela, sem
  mudar a hora do reset, e o que foi lido antes da queda sai. Queda menor é oscilação e não muda a barra. A sessão
  parada não baixa o valor nem o faz voltar ao de antes do reset, porque a statusline segue a mesma regra da
  importação ([Leituras da statusline](#de-onde-vêm-os-dados)).
- **A quem pertence a leitura da statusline.** O JSON da statusline não diz a conta, e uma sessão aberta antes de uma
  troca segue reportando a conta antiga. A leitura vai para a conta cujo reset semanal do `accounts.json` bate com o
  `resets_at` dela (tolerância de 90 s). Sem conta, ou com duas contas no mesmo horário, ela é ignorada.
- **Leitura vencida.** Se a janela da última leitura já zerou, a barra mostra "—" e o próximo reset, em vez de um valor
  que não vale mais. É o caso comum da conta inativa.
- **Codex.** `codex app-server`, método `account/rateLimits/read`, uma vez ao subir o serviço e depois no máximo a cada
  5 minutos, só enquanto algo consulta a rota. Se falhar ou sem `CODEX_EXE`, valem os logs de sessão de `CODEX_HOME`.

**Instalação.** O `herdr/setup.json` segue o contrato do herdr-setup, que instala o mod e é o dono do layout: registre
este projeto no `projetos.local.json` dele e rode `python instalar.py barras-uso`. A URL do serviço sai do `.env` na
hora de instalar, e os ícones, do `BRAND_DIR`; mudou `HOST`, `PORT` ou os ícones, instale de novo. O herdr-setup é uma
ferramenta minha que ainda não é pública. Sem ele, `node herdr/preparar.js --destino <pasta>` monta a pasta do mod, e pôr
essa pasta no herdr e no layout fica por sua conta.

**Statusline.** Para as barras acompanharem as sessões entre uma leitura e outra do probe, o comando de statusline do
Claude Code precisa gravar `<CLAUDE_DIR>/usage-limits/<session_id>.json` com `{ "rate_limits": <o rate_limits recebido> }`,
só quando o valor mudar, porque a data do arquivo serve de hora da leitura. Sem isso, o Claude fica só com o probe, nas
barras e no histórico do %. Arquivos
com mais de 8 dias são apagados pelo serviço. Se existir uma segunda pasta (`CLAUDE_SIDE_DIR`, ou `<CLAUDE_DIR>-side`),
as barras leem também o `usage-limits` dela, e cada leitura vai para a conta dona do reset semanal. Pasta ausente é como
pasta sem leituras.

## Configuração

Requer **Node 26 ou mais novo** (usa `node:sqlite` e `Temporal`). Não tem dependências npm.

1. Copie `.env.example` para `.env` e preencha:
   - `PORT`, a porta do servidor;
   - `CLAUDE_DIR`, a pasta de dados do Claude Code;
   - opcionalmente, `USAGE_PROBE=on`, que liga a leitura própria do %, e o `CLAUDE_EXE` que ela exige, por caminho
     absoluto, porque o `PATH` do serviço pode não tê-lo ([Leitura do % do limite](#leitura-do--do-limite));
   - opcionalmente, `DESKTOP_USAGE_FILE`, `HOST` e `DB_PATH`;
   - opcionalmente, `BRAND_NAME` e `BRAND_DIR` ([A marca é sua](#a-marca-é-sua));
   - opcionalmente, `CLAUDE_SIDE_DIR` (segunda pasta do Claude Code; padrão: `<CLAUDE_DIR>-side`, se existir);
   - opcionalmente, `CLAUDE_JSON` (de onde sai a conta ativa; padrão: `.claude.json` na pasta-mãe de `CLAUDE_DIR`) e
     `CLAUDE_SWAP_HISTORY` (log do claude-swap; padrão: `%LOCALAPPDATA%\claude-swap\history.jsonl`, se a pasta
     existir);
   - opcionalmente, `CODEX_EXE` (executável nativo do Codex, para as barras do herdr; um `.cmd` não serve) e `CODEX_HOME`
     (padrão: `.codex` na pasta do usuário).
2. O que é regra, e não máquina, fica em `config.json`: `w`, o peso por modelo, fuso, preços, a calibração do % estimado
   (`pct.estimate`) e o reset semanal de conta sem cadastro.
3. As contas ficam em `accounts.json` (fora do git; o modelo é `accounts.example.json`): `id`, rótulo, como
   reconhecê-la (`match`: e-mail, `orgUuid` para as respostas e as leituras do Desktop e, opcional, `accountUuid`),
   reset semanal e períodos de plano. Sem o arquivo, o serviço sobe e toda conta aparece como desconhecida, sem plano e sem %.
   O `accounts.example.json` traz o caso de uma conta ([Instalação](#instalação)). Com duas contas, uma troca de plano
   e a conta de API, fica assim:

   ```json
   {
     "accounts": [
       {
         "id": "trabalho",
         "label": "trabalho",
         "match": { "email": "<EMAIL_DA_CONTA>", "orgUuid": "<ORG_UUID>" },
         "weekReset": { "weekday": 1, "time": "08:00" },
         "plans": [
           { "name": "Max", "from": null, "to": "2026-10-01T10:00:00-03:00", "tier": "default_claude_max_5x" },
           { "name": "Ultra", "from": "2026-10-01T10:00:00-03:00", "to": null, "tier": "default_claude_max_20x" }
         ]
       },
       {
         "id": "pessoal",
         "label": "pessoal",
         "match": { "email": "<EMAIL_DA_CONTA>", "orgUuid": "<ORG_UUID>", "accountUuid": "<ACCOUNT_UUID>" },
         "weekReset": { "weekday": 3, "time": "03:00" },
         "plans": [{ "name": "Pro", "from": "2026-11-01T10:00:00-03:00", "to": null, "tier": "default_claude_ai" }]
       },
       {
         "type": "api",
         "label": "API - <ORG>",
         "cycle": { "day": 1, "time": "00:00", "timezone": "UTC" },
         "credits": [{ "usd": 200, "from": "2026-10-01T00:00:00Z", "to": null }]
       }
     ]
   }
   ```

   - **Troca de plano:** feche o período atual em `plans` (`to`) e abra um novo (`from`), com o instante da troca.
     Se o % semanal não zerou na troca, marque o plano novo com `"pctContinues": true`. O `tier` (opcional) é o
     `organizationRateLimitTier` da conta: quando ele muda, a barra de status avisa.
   - **Plano que só mudou de nome** não é troca: fica uma entrada só, com o nome atual, desde a contratação. Duas
     entradas fariam o mesmo plano aparecer como dois, com "(misto)", marca de troca no gráfico e a taxa do % estimado
     dividida. O Max 5x virou Max e o Max 20x virou Ultra assim (ver `docs/ferramentas-externas.md`).
   - **Mudança de fuso ou de reset:** os buckets de dia e semana são recalculados no próximo boot.
   - **Dois tipos de conta.** Entrada sem `type` (ou com `"type": "subscription"`) é uma conta claude.ai, como acima.
     A entrada `"type": "api"` é a conta de API, no máximo uma, sem `id`, `match`, `weekReset` nem `plans`:
     - `label`: o rótulo da visão (padrão "API key");
     - `cycle`: quando o crédito renova. `day` de 1 a 28, `time` em `HH:MM` e `timezone` opcional (padrão: o do
       `config.json`). O Console mostra as datas em UTC, então o ciclo dele leva `"timezone": "UTC"`;
     - `credits`: períodos `{ "usd", "from", "to" }`, como os de `plans`. Mudou o valor do crédito: feche o período e
       abra outro.
   - `config.json` e `accounts.json` são validados no boot. Data inválida, planos ou créditos sobrepostos, fuso
     desconhecido, `weekReset` ou `cycle` fora do formato, `type` desconhecido, mais de uma conta de API ou número
     ausente param o serviço com uma mensagem que cita a chave.

## Rodar

```sh
npm start    # servidor + importação + leitura do %, se ligada
npm test     # testes (node --test)
```

Na primeira execução a importação lê todo o histórico, o que pode levar alguns minutos. Enquanto isso a tela mostra
o progresso. As execuções seguintes leem só o que é novo. O botão "atualizar agora" dispara na hora a importação e,
se ligada, a leitura do %.

### Como serviço no PM2

Entrada no `ecosystem.config.js` do PM2, ajustando os caminhos:

```js
{
  name: 'claude-stats',
  cwd: '<REPO_ROOT>',
  // Porta, caminhos e executável do claude vêm do .env do projeto.
  script: 'src/main.js',
  interpreter: '<NODE_26>',
  time: true,
  autorestart: true,
  max_restarts: 10,
  restart_delay: 5000
}
```

### Reimportar do zero

Pare o serviço e apague o banco (`data/claude-stats.db` e os arquivos `-wal`/`-shm`). A próxima execução importa
tudo de novo. Respostas de transcripts que já foram apagados se perdem nesse caso, porque só existiam no banco. O mesmo
vale para as leituras do % do probe e da statusline.
**Não apague o `data/account-history.jsonl`:** é a linha do tempo de contas, e ela não pode ser refeita a partir dos
transcripts.

## Limitações conhecidas

- Os tokens cobrem só o Claude Code **desta máquina**; o % oficial cobre a conta inteira.
- O % oficial só existe a partir do que o Desktop, o probe ou a statusline gravaram. Antes disso, e em dia sem leitura, o que
  aparece é o % estimado, com "≈". O rodapé da tela diz a data da primeira leitura e a calibração da estimativa.
- O % estimado erra em média uns 10% do valor, e mais em período curto ou atípico. Uso fora do Claude Code desta
  máquina não aparece nele.
- Respostas por API key de versões antigas do Claude Code, sem a linha `api-request`, entram como assinatura.
- Uma resposta sem `requestRef`, ou cujo `requestRef` não tem a `api-request` no mesmo arquivo, herda a auth da
  última `api-request` lida no arquivo, o que pode errar em sessão que mistura chave e OAuth. Bancos anteriores à classificação por resposta são corrigidos uma vez, na primeira
  importação, relendo os arquivos das sessões antes marcadas como chave; o que já tinha sido apagado pelo Claude
  Code segue com a classificação da sessão.
- Dias anteriores ao transcript mais antigo existem só como estatístico do `stats-cache.json`. Eles aparecem como
  "—" nos tokens e ganham a marca de histórico incompleto.
- O US$ usa preço de lista da API, e não é o que a assinatura cobra (na visão API key, é).
- Há uma conta de API só. A `api-request` não diz qual chave nem qual organização, então toda resposta por chave
  vai para ela.
- O crédito e o ciclo não são lidos do Console: o US$ é calculado pelos tokens e o ciclo é o que está no
  `accounts.json`. Se o Console mudar o valor ou a data de renovação, ajuste `credits` e `cycle`.
- Sem `credential_org` no transcript (Claude Code anterior ao 2.1.281, alguns subagentes fork, ou se uma versão nova deixar
  de gravá-la), com a organização fora do `accounts.json` ou com a mesma em duas contas dele, a atribuição volta a ser só
  pelo horário e pelas janelas da side. Nesse caso, a sessão que seguir usando o login antigo depois de uma troca, e o
  subagente longo da side fora da janela, caem na conta errada.
- Com a segunda pasta (`CLAUDE_SIDE_DIR`) logada, a conta fora de uso tem leitura do % pelo probe e os tokens dela
  entram na conta certa. Sem isso, o % dela vem só do Desktop (se ele estiver logado nela) ou da statusline de
  uma sessão ainda aberta com o login dela, e uso dela em outro lugar só aparece quando ela volta a ser a ativa.
- `claude-side -p` com `-c`/`--continue` ou `--fork-session` não grava janela, porque o id da sessão não é conhecido de
  antemão e a statusline não roda no `-p`: sem `credential_org`, essas respostas ficam na conta da principal.
- Troca feita sem o claude-swap (`/login`) entra com o horário da conferência, que roda a cada importação.
- Só uma leitura do probe ou do Desktop marca a queda do % no meio da semana. Com a leitura do % suspensa pelo
  disjuntor e sem o Desktop, um reset do limite pela Anthropic não aparece nas barras nem no % oficial até o probe
  voltar, e as leituras da statusline desse intervalo se perdem: a importação as recusa, e o arquivo de cada sessão só
  guarda o último valor.

## Licença

[PolyForm Noncommercial 1.0.0](LICENSE.md): use, estude, mude e passe adiante à vontade, desde que não seja para ganhar
dinheiro. Quem distribui uma cópia ou uma versão modificada leva junto a licença e as linhas `Required Notice:`, que são
o crédito. O código é aberto para ler, mas, pela restrição comercial, isto não é "open source" na definição da OSI.

Colocou em produção, ou fez o seu a partir da ideia daqui? Um "inspirado no claude-stats, de
[William J. Venancio](https://github.com/PaiCthulhu)" em algum canto visível é o mínimo que se pede.

A fonte Archivo tem licença própria, a SIL Open Font License (`public/fonts/OFL.txt`).
