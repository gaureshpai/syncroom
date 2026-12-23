module invite_policy {
  var valid: bool
  var verified: bool
  var accountMatches: bool
  var accepted: bool
  var revoked: bool
  var bearerClaimed: bool

  action init = all {
    valid' = true, verified' = false, accountMatches' = false,
    accepted' = false, revoked' = false, bearerClaimed' = false
  }
  action step = {
    nondet op = 0.to(5).oneOf()
    val verify = op == 0
    val accountMatch = op == 1
    val revoke = op == 2 and not(accepted or revoked)
    val accept = op == 3 and valid and verified and accountMatches and not(accepted or revoked)
    val bearer = op == 4 and valid and not(accepted or revoked)
    all {
      verified' = if (verified or verify) true else false,
      accountMatches' = if (accountMatches or accountMatch) true else false,
      revoked' = if (revoked or revoke) true else false,
      accepted' = if (accepted or accept) true else false,
      bearerClaimed' = if (bearerClaimed or bearer) true else false,
      valid' = valid
    }
  }
  val safety = all {
    not(accepted and revoked),
    accepted implies (verified and accountMatches),
    revoked implies not(accepted)
  }
}
