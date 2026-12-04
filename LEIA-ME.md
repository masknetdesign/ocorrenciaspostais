# Ocorrências Postais — versão com login e banco de dados

Este pacote contém a aplicação completa: a página que o entregador usa e o
servidor que guarda contas (matrícula + senha) e ocorrências.

## O que tem dentro

| Arquivo | Para que serve |
| --- | --- |
| `worker.js` | O servidor (backend). Trata cadastro, login, logout, sessão e o criar/editar/excluir/excluir tudo das ocorrências. |
| `public/index.html` | A tela do app (login, cadastro, formulário de registro, histórico). |
| `public/styles.css` | O visual do app. |
| `public/app.js` | O comportamento da tela: consulta de CEP, validação, chamadas ao servidor. |
| `manifest.json` | Ficha usada para publicar o app na hospedagem (entrada, pasta de arquivos estáticos, data de compatibilidade). |
| `wrangler.test.jsonc` | Configuração para rodar o app no seu computador com banco local. |
| `package.json` / `package-lock.json` | Dependências (o `wrangler`, ferramenta da Cloudflare). |

## Como o login funciona

- A conta é identificada pela **matrícula funcional** (4 a 12 números) e uma senha de no mínimo 4 caracteres. Não há e-mail.
- A senha **nunca é guardada como texto**: o servidor guarda um "hash" PBKDF2-SHA256 com sal aleatório e 100.000 iterações.
- Ao entrar, o servidor cria uma sessão válida por 30 dias e a entrega de duas formas: um cookie `sessao_op` (HttpOnly/Secure/SameSite=Lax) e um token no corpo da resposta. O app guarda esse token no navegador e o envia no cabeçalho `Authorization: Bearer ...`, o que mantém o login funcionando mesmo quando o navegador bloqueia cookies (por exemplo, dentro de painéis de visualização incorporados).
- No banco, a sessão aparece apenas como SHA-256 do token.
- Toda consulta é filtrada pela matrícula da sessão: uma conta nunca vê dados de outra.

## Banco de dados (D1)

O schema é criado sozinho no primeiro acesso:

- `usuarios` — matrícula, sal, hash, iterações, data de criação.
- `sessoes` — hash do token, matrícula, criação, expiração.
- `ocorrencias` — id, matrícula, código do objeto, CEP, destinatário, endereço, motivo, observação, entregador, data do fato, tentativa, criação e última edição.

A "tentativa" (1 a 3) é calculada pelo servidor: conta quantos registros já
existem com o mesmo código de objeto **ou** o mesmo endereço para aquela
matrícula (ignorando o próprio registro, quando é edição) e soma 1.

## Rodar no seu computador

Precisa de Node.js instalado (versão 20 ou mais recente).

```bash
npm install
npx wrangler dev --config wrangler.test.jsonc
```

Depois abra `http://127.0.0.1:8787`. Os dados ficam em um banco local dentro da
pasta `.wrangler/` — não são os mesmos do site publicado.

Para começar do zero, apague a pasta `.wrangler/` e rode de novo.

## Publicar (hospedagem Cloudflare / Freebuff Sites)

- O pacote está pronto para o formato de manifesto: `worker.js` como módulo ESM,
  `public/` como arquivos estáticos e o banco D1 ligado ao servidor pelo nome `DB`.
- Depois de publicar, é preciso existir um banco D1 associado ao app; o schema
  é criado automaticamente na primeira requisição.
- Se um dia quiser publicar por conta própria na Cloudflare, crie o banco com
  `npx wrangler d1 create ocorrencias`, copie o `database_id` para uma
  configuração de produção e troque o `database_id` de exemplo do
  `wrangler.test.jsonc`.

## Coisas que esta versão ainda não tem

- "Esqueci minha senha" (redefinição).
- Exclusão da própria conta.
- Limite de tentativas de login / bloqueio temporário.
