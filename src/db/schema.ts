import { pgTable, serial, varchar, integer } from 'drizzle-orm/pg-core';

export const scores = pgTable('scores', {
  id: serial('id').primaryKey(),
  pseudo: varchar('pseudo', { length: 50 }).notNull().unique(),
  points: integer('points').default(0).notNull(),
});
