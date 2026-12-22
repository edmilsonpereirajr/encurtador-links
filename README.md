# Atalho — encurtador de links

Cole um link longo, ganhe um link curto e veja quantas pessoas clicaram. Tem conta com login, gráfico de cliques por dia e de onde vieram os visitantes.

Feito com **Node.js puro e SQLite, sem nenhuma dependência** (nada de `npm install`).

![Lista de links](docs/lista.png)

## O que ele faz

- Cadastro e login (senha com scrypt, sessão em cookie `HttpOnly`)
- Encurta qualquer link `http`/`https`, com endereço aleatório ou personalizado (`/meu-portfolio`)
- Data de validade opcional, desativar, reativar, editar e apagar
- Estatísticas por link: 7, 30 ou 90 dias, visitantes únicos, origem (Instagram, LinkedIn…), aparelho e navegador
- Robôs (prévia do WhatsApp, buscadores) são detectados e **não entram na contagem**
- Tema claro e escuro, funciona no celular

| Estatísticas | Celular |
|---|---|
| ![Estatísticas](docs/estatisticas.png) | ![Celular](docs/celular.png) |

## Como rodar

Precisa do [Node.js](https://nodejs.org) versão **22.13 ou mais nova** (`node -v` mostra a sua).

```
node server.js
```

Abra http://localhost:3000, crie uma conta e encurte o primeiro link.

Os dados ficam no arquivo `atalho.db`, criado sozinho na primeira vez.

### Configurações (variáveis de ambiente)

| Nome | Para que serve | Padrão |
|---|---|---|
| `PORT` | porta do servidor | `3000` |
| `DB_FILE` | onde guardar o banco | `atalho.db` |
| `NODE_ENV` | use `production` no ar (cookie só por HTTPS) | — |
| `TRUST_PROXY` | use `1` atrás de proxy (Render, Railway, Nginx) para ler o IP certo | desligado |
| `BASE_URL` | endereço público, ex. `https://atalho.meusite.com`; vira o prefixo dos links curtos | detectado |

No PowerShell: `$env:PORT=4000; node server.js`

## Testes

```
npm test
```

São 27 testes automáticos (validação de links, login, limites de uso, contagem de cliques, fuso horário, etc.).

## Segurança e privacidade

- **O IP do visitante nunca é gravado.** O "visitante único" é um código gerado com IP + navegador + dia + um segredo do servidor; não dá para voltar ao IP.
- Senhas guardadas só como hash; o token de sessão também só existe como hash no banco.
- Links de destino são validados: só `http`/`https`, sem usuário e senha na URL, e **bloqueia endereços internos** (`localhost`, `192.168.x.x`, `10.x.x.x`, etc.), para o encurtador não virar ponte para a rede interna.
- Limites de uso: tentativas de login, cadastros, links criados por hora e cliques por IP.
- A API só aceita JSON e a página não usa script ou estilo embutido (CSP restrita), o que protege contra CSRF e XSS.
- O redirecionamento usa `302` sem cache, então desativar ou expirar um link vale na hora.

**Atenção se for abrir ao público:** encurtadores são muito usados para golpe (phishing). Antes de liberar o cadastro para qualquer um, pense em um jeito de denunciar e remover links.

## API

Todas as rotas `/api` falam JSON. Exceto cadastro e login, exigem estar logado.

| Método | Rota | O que faz |
|---|---|---|
| POST | `/api/register` | cria conta (`name`, `email`, `password`) |
| POST | `/api/login` | entra |
| POST | `/api/logout` | sai |
| GET | `/api/me` | quem está logado |
| GET | `/api/links` | lista seus links |
| POST | `/api/links` | cria (`url`, e opcionais `slug`, `title`, `expiresAt`) |
| GET / PATCH / DELETE | `/api/links/:id` | ver, editar, apagar |
| GET | `/api/links/:id/stats?days=7&tz=-180` | estatísticas (`tz` = minutos do seu fuso em relação ao UTC) |
| GET | `/:slug` | o redirecionamento em si |
| GET | `/health` | verificação de saúde para a hospedagem |

## Colocar no ar

Como o banco é um arquivo SQLite, precisa de uma hospedagem que **mantenha disco** (Render, Railway, Fly.io, um VPS). Hospedagens "serverless" como a Vercel apagam o arquivo a cada execução e **não servem** para este projeto.

Configuração mínima:

```
NODE_ENV=production
TRUST_PROXY=1
BASE_URL=https://seu-endereco
DB_FILE=/dados/atalho.db     # pasta com disco persistente
```

Comando de início: `node server.js`.

## Estrutura

```
server.js     rotas, login, redirecionamento, limites
db.js         tabelas do SQLite
lib.js        validação de links, detecção de robôs, visitante anônimo
public/       a tela (HTML, CSS e JavaScript sem framework)
test/         testes automáticos
```

Feito por SantzzDev.
