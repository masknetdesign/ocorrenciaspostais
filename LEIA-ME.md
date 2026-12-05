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

## Destinatário repetido e ocorrência duplicada

Enquanto o entregador preenche o formulário, o app consulta o servidor e avisa:

- **Destinatário já cadastrado** — quando o nome digitado (sem diferenciar
  acentos, maiúsculas ou espaços a mais) já aparece em alguma ocorrência do
  banco. O aviso mostra em quantas ocorrências, quantas são do próprio
  entregador e qual foi o último registro (data, motivo, endereço e tentativa).
- **Esta ocorrência já está registrada** — quando já existe, na mesma conta,
  um registro com o **mesmo motivo**, o **mesmo objeto** (ou o mesmo
  destinatário no mesmo endereço) e a **mesma data**. Nesse caso o envio é
  bloqueado, tanto na tela quanto no servidor (`409`), e o app mostra o
  registro que já existe para o entregador conferir.

Regras implantadas em `worker.js`:

- `GET /api/verificar?destinatario=&codigo=&endereco=&motivo=&quando=&ignorar=`
  devolve `destinatario` (contagem e último registro) e `duplicada` (registro
  igual, se houver). Todo o cálculo é feito no servidor.
- `POST /api/ocorrencias` e `PUT /api/ocorrencias/:id` respondem `409` com
  `{ erro, existente }` quando o registro é repetido. Na edição, o próprio
  registro é ignorado na comparação.

O bloqueio de repetição é por conta: dois entregadores podem registrar o mesmo
destinatário, mas cada um vê o aviso de que aquele nome já existe no banco.

## Leitor de código de barras e ditado por voz

Dois atalhos no topo do formulário de registro:

- **Leitor de código de barras** — o botão com as barrinhas ao lado do campo
  *Código do objeto* abre a câmera do aparelho e procura o código na etiqueta
  (Code 128, Code 39, QR, ITF/codabar e afins). Ao ler:
  - código de objeto dos Correios (`AA123456789BR`) preenche o campo *Código*;
  - um CEP de 8 dígitos (puro ou escrito `CEP 01310-100`) preenche o *CEP* e o
    endereço é completado sozinho pela consulta de CEP;
  - QR com os dados em JSON (`{"codigo", "destinatario", "endereco", "cep"}`) ou
    com partes separadas por `|` preenche código, destinatário e endereço.
  - A leitura usa a API `BarcodeDetector` do próprio navegador e precisa de
    HTTPS. Funciona bem no Chrome/Edge no Android e no desktop; no Safari do
    iPhone esse recurso ainda não existe e o app avisa para digitar o código.
  - Leitores USB e Bluetooth continuam funcionando como sempre: eles digitam
    direto no campo, com o cursor nele.
- **Ditar ocorrência** — o botão com o microfone usa o reconhecimento de voz do
  navegador (Chrome, Edge e Android; precisa de internet) e preenche os campos a
  partir do que foi falado. Exemplos que funcionam:

  > “destinatário João da Silva, endereço Rua das Flores 120, motivo ausente”

  > “código AA123456789BR, CEP 01310-100, número 120, observação portão lacrado”

  Também funciona falando do jeito natural, sem dizer o nome dos campos: o app
  separa o nome, o endereço, o CEP, o número e o motivo:

  > “João da Silva, Rua das Flores 120, CEP 01310-100, não estava em casa”

  > “objeto AA123456789BR para Ana Paula na rua das Palmeiras 55, recusou”

  Palavras que ajudam a separar os campos quando a fala é corrida: *código*,
  *destinatário*, *endereço*, *rua*, *avenida*, *CEP*, *número*, *bairro*,
  *complemento*, *motivo*, *observação* (ou *obs*). O motivo é identificado por
  palavras como *ausente*, *endereço insuficiente*, *mudou-se*, *recusado*,
  *fora do perímetro* e *falecido*; o trecho do motivo não vai para o endereço
  nem para o nome. O código pode ser falado letra por letra (“á á um dois
  três…”). Nada é salvo sozinho: o entregador confere e toca em *Registrar
  ocorrência*.

Nenhum dado de voz ou de câmera é enviado ao servidor do app: a transcrição é
feita pelo navegador (no Chrome, pelo serviço de voz do Google) e a imagem da
câmera não sai do aparelho.

## Rodar no seu computador

Precisa de Node.js instalado (versão 20 ou mais recente).

```bash
npm install
npx wrangler dev --config wrangler.test.jsonc   # ou apenas: npm run preview
```

Depois abra `http://127.0.0.1:8787`. Os dados ficam em um banco local dentro da
pasta `.wrangler/` — não são os mesmos do site publicado.

Para começar do zero, apague a pasta `.wrangler/` e rode de novo.

## Publicar na sua conta Cloudflare (via GitHub)

O `wrangler.jsonc` desta pasta é a configuração de produção. **Ele é obrigatório**:
se o repositório não tiver esse arquivo, o build do Cloudflare cria um sozinho,
deixando o app só com os arquivos estáticos — sem servidor e sem banco — e o
login passa a responder "não foi possível falar com o servidor".

Passo a passo:

1. Crie o banco de dados uma única vez, no seu computador, dentro do repositório:

   ```bash
   npx wrangler login
   npx wrangler d1 create ocorrencias-postais
   ```

   O comando imprime um `database_id`. Copie esse valor para o campo
   `database_id` do `wrangler.jsonc` (no lugar de `COLE_AQUI_O_ID_DO_BANCO`).

2. Envie o repositório para o GitHub já com `wrangler.jsonc`, `worker.js`,
   `public/` e `package.json` na raiz.

3. No painel do Cloudflare → Workers & Pages → o projeto do app → Settings:
   - Build command: `npm install` (ou deixe vazio)
   - Deploy command: `npx wrangler deploy`
   - Root directory: a raiz do repositório

4. Faça um novo deploy. No log deve aparecer o upload do `worker.js` e do banco
   (algo como `env.DB`), e não apenas "Total Upload: 0.31 KiB".

5. Abra o endereço `.workers.dev` e crie uma conta nova. O banco começa vazio:
   contas e ocorrências criadas no endereço de testes não são copiadas.

Se aparecer erro dizendo que o banco não existe, o `database_id` do
`wrangler.jsonc` não corresponde a nenhum banco da sua conta — repita o passo 1
(também vale conferir se você está logado na conta certa).

As tabelas são criadas automaticamente na primeira requisição, não é preciso
rodar SQL à mão.

## Coisas que esta versão ainda não tem

- "Esqueci minha senha" (redefinição).
- Exclusão da própria conta.
- Limite de tentativas de login / bloqueio temporário.
