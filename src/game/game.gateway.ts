import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { sql, desc } from 'drizzle-orm';
import { db } from '../db';
import { scores } from '../db/schema';

@WebSocketGateway({ cors: { origin: '*' } })
export class GameGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;

  // Étape 2 — pseudos des joueurs connectés (clé = socket.id)
  private players = new Map<string, string>();

  // Étape 3 — état de la manche en cours, par room
  private roundState = new Map<string, { locked: boolean; winner?: string }>();

  handleConnection(client: Socket) {
    console.log(`✅ Connecté : ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    console.log(`❌ Déconnecté : ${client.id}`);
    this.players.delete(client.id);
  }

  // Étape 1 — echo ping/pong
  @SubscribeMessage('ping')
  handlePing(@MessageBody() data: string, @ConnectedSocket() client: Socket) {
    console.log(`Ping reçu de ${client.id} : ${data}`);
    return { event: 'pong', data: `Reçu : ${data}` };
  }

  // Étape 2 — rejoindre une room avec un pseudo
  @SubscribeMessage('join')
  async handleJoin(
    @MessageBody() data: { room: string; pseudo: string },
    @ConnectedSocket() client: Socket,
  ) {
    await client.join(data.room);
    this.players.set(client.id, data.pseudo);

    this.server.to(data.room).emit('player-joined', {
      pseudo: data.pseudo,
      message: `${data.pseudo} a rejoint la partie 🎮`,
    });
  }

  // Étape 3 — l'animateur lance une nouvelle manche
  @SubscribeMessage('start-round')
  handleStartRound(@MessageBody() data: { room: string }) {
    this.roundState.set(data.room, { locked: false });
    this.server.to(data.room).emit('round-started', {
      message: '🟢 Question lancée — à vos buzzers !',
    });
  }

  // Étape 3 — un joueur buzze (premier arrivé, premier servi)
  @SubscribeMessage('buzz')
  handleBuzz(
    @MessageBody() data: { room: string },
    @ConnectedSocket() client: Socket,
  ) {
    const state = this.roundState.get(data.room);
    const pseudo = this.players.get(client.id) ?? 'Inconnu';

    // ⚠️ Verrouillage synchrone AVANT tout await pour éviter la race condition
    if (!state || state.locked) {
      return; // trop tard, quelqu'un a déjà buzzé
    }
    state.locked = true;
    state.winner = client.id;

    this.server.to(data.room).emit('buzz-winner', {
      pseudo,
      message: `🔔 ${pseudo} a buzzé en premier !`,
    });
  }

  // Étape 3 & 4 — l'animateur valide la bonne réponse → +1 persisté en base
  @SubscribeMessage('award-point')
  async handleAward(@MessageBody() data: { room: string }) {
    const state = this.roundState.get(data.room);
    if (!state?.winner) return;

    const pseudo = this.players.get(state.winner) ?? 'Inconnu';

    this.server.to(data.room).emit('point-awarded', {
      pseudo,
      message: `✅ Point validé pour ${pseudo}`,
    });

    // Étape 4 — upsert atomique : crée la ligne si absente, sinon +1
    try {
      await db
        .insert(scores)
        .values({ pseudo, points: 1 })
        .onConflictDoUpdate({
          target: scores.pseudo,
          set: { points: sql`${scores.points} + 1` },
        });

      const leaderboard = await db
        .select()
        .from(scores)
        .orderBy(desc(scores.points));

      this.server.to(data.room).emit('leaderboard', leaderboard);
    } catch (err) {
      console.error('DB non disponible, score non persisté :', err);
    }
  }
}
