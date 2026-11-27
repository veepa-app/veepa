# Veepa - como rodar
1. Instale o Node.js (nodejs.org).
2. O arquivo .env ja tem o Client ID. Confira se http://localhost:3000 esta em "Origens JavaScript autorizadas" no Google Cloud.
3. Rode: npm install && npm start
4. Abra http://localhost:3000 (o microfone so funciona em localhost ou HTTPS).

Como funciona
- Qualquer pessoa logada cria a sua sala e vira DONO.
- DONO: da/tira ADM, expulsa qualquer um, tranca sala e cadeiras, poe musica, exclui a sala.
- ADM: expulsa membros, tira da cadeira, tranca/destranca cadeiras e a sala, poe musica.
- 8 cadeirinhas: quem senta fala por voz. Cadeira trancada so ADM/dono ocupam.
- Musica: link do YouTube toca para todos na sala.
