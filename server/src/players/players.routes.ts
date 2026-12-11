import { Router } from 'express';
import { requireAuth } from '../auth/auth.middleware';
import { userStore } from '../db/userStore';
import { isValidUsername } from '../db/username';

export const playersRouter = Router();

playersRouter.get('/:username', requireAuth, (req, res) => {
  const username = req.params.username;
  const user = isValidUsername(username) ? userStore.byUsername(username) : undefined;
  if (!user) {
    res.status(404).json({ error: { message: 'No player with that username.' } });
    return;
  }
  // Totals, not games.length: the stored history is capped (see userStore).
  const gamesPlayed = user.gamesPlayed ?? user.games.length;
  const gamesWon = user.gamesWon ?? user.games.filter((g) => g.won).length;
  res.json({
    username: user.username,
    displayName: user.displayName,
    gamesPlayed,
    gamesWon,
    games: user.games,
  });
});
