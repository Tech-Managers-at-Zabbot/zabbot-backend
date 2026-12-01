# STAGING subscriber-achievement leaderboard validation

Only confirmed subscribers (including a valid completed trial checkout) with role `user` or `admin` may appear in public rankings. Admin status alone never qualifies an account. Expiration or cancellation does NOT erase scores or eligibility. Blocked, unverified, soft-deleted or inactive user accounts remain excluded. Trialing/subscription transaction must match an actual user_subscriptions row; pending/failed/refunded transactions do not qualify.

1. Before deployment, note STAGING leaderboard counts/scores; do not delete or zero records.
2. After deploy, view Today, This Week and All Time; all three must return at most 15 eligible users, ordered by their respective score. For STAGING All Time, confirm eligible admins Kaaro Ojire (1,555), Bola Agbonile (1,315), olaide konkobelow (735) lead if their scores/eligibility have not changed.
3. Verify a free account with a score row does not appear; its historical score remains unchanged. Verify a nonsubscribing admin also does not appear.
4. Verify a verified monthly/annual/lifetime trial starter appears after checkout, even at 0 points. A new Google-account subscriber must also be initialized.
5. Cancel/expire a valid subscriber in STAGING only; ensure they remain eligible for All Time at original score, and day/week reset normally.
6. Verify failed, pending and refunded checkout records alone do not qualify, and inactive/blocked users stay excluded.
7. Score update for a Google/legacy account with no leaderboard row should initialize a zero-valued row and increment its score. A free account remains absent from public rankings.
8. Confirm individual rank calculations are also relative to eligible historical subscribers; free users get null public ranks.
9. Confirm Pàrà, Journey, Stripe entitlements, subscriptions, and free lesson access remain untouched.

No database migration required. This branch changes only the publicly listed ranks and initialization of missing score rows; it does not revoke earned points or alter subscriptions.
