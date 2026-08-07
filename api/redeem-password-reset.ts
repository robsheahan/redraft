import {
  openPasswordResetHandoff,
  PasswordResetHandoffError,
  passwordResetHandoffSecret,
} from '../lib/password-reset-handoff.js';
import { withHandler } from '../lib/with-handler.js';

/**
 * Decrypt a password-reset handoff only after a deliberate browser POST.
 *
 * Email security scanners may GET the public handoff page, but that does not
 * expose or consume Supabase's one-time recovery credential.
 */
export default withHandler(
  { methods: ['POST'], auth: 'none', label: 'redeem-password-reset' },
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');

    const token = req.body?.token;
    if (typeof token !== 'string' || !token) {
      return res.status(400).json({
        error: 'This password-reset link is invalid or has expired. Please request a new one.',
      });
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    if (!supabaseUrl) {
      throw new Error('SUPABASE_URL is required to redeem a password-reset handoff');
    }

    try {
      const redirectTo = openPasswordResetHandoff(
        token,
        passwordResetHandoffSecret(),
        supabaseUrl,
      );
      return res.status(200).json({ redirectTo });
    } catch (error) {
      if (!(error instanceof PasswordResetHandoffError)) throw error;
      return res.status(400).json({
        error: 'This password-reset link is invalid or has expired. Please request a new one.',
      });
    }
  },
);
