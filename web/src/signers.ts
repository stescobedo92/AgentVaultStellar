import { getNetwork, isConnected, requestAccess, signTransaction } from '@stellar/freighter-api'
import { Keypair, StrKey, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk'
import { config } from './config'
import type { Signer } from './vault'

/** Signs with a key held in memory. */
export function keySigner(secret: string): Signer {
  if (!StrKey.isValidEd25519SecretSeed(secret.trim())) {
    throw new Error('That is not a Stellar secret key. It has 56 characters and starts with S.')
  }
  const key = Keypair.fromSecret(secret.trim())
  return {
    address: key.publicKey(),
    async sign(tx) {
      tx.sign(key)
      return tx
    },
  }
}

/** Asks Freighter for access. Every transaction still needs its own approval. */
export async function connectFreighter(): Promise<Signer> {
  if (!(await isConnected()).isConnected) {
    throw new Error('Freighter was not found. Install it from freighter.app and reload this page.')
  }
  const { address, error } = await requestAccess()
  if (error || !address) throw new Error('Freighter did not share an account. Approve the request to connect.')
  if ((await getNetwork()).networkPassphrase !== config.networkPassphrase) {
    throw new Error('Freighter is on another network. Switch it to Testnet and connect again.')
  }
  return {
    address,
    async sign(tx) {
      const { signedTxXdr, error } = await signTransaction(tx.toXdr(), {
        networkPassphrase: config.networkPassphrase,
        address,
      })
      if (error) throw new Error('Freighter did not sign the transaction, so nothing changed.')
      return TransactionBuilder.fromXdr(signedTxXdr, config.networkPassphrase) as Transaction
    },
  }
}
