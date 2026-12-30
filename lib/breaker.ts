export class Circuit {
  failures = 0
  until = 0
  probing = false
  async run<T>(action: () => Promise<T>): Promise<T> {
    const probe = this.until !== 0
    if (this.until > Date.now() || this.probing) throw Error('Dependency circuit open')
    if (probe) this.probing = true
    try {
      const value = await action()
      this.failures = 0
      this.until = 0
      return value
    } catch (err) {
      if (++this.failures >= 3) this.until = Date.now() + 5000
      throw err
    } finally {
      if (probe) this.probing = false
    }
  }
}
