import deployment from '../../config/testnet.json'

/** The public IDs written by `scripts/deploy`. */
export const config = deployment

export const txUrl = (hash: string) => `${config.explorerUrl}/tx/${hash}`
export const accountUrl = (address: string) => `${config.explorerUrl}/account/${address}`
export const contractUrl = `${config.explorerUrl}/contract/${config.contractId}`
