import { gql, useQuery } from 'symphony';

const TEAM = gql`
  query Team {
    team(id: "t1") {
      name
    }
  }
`;

const ACCOUNT = gql.from('billing')`
  query Account {
    account(id: "t1") {
      plan
    }
  }
`;

export default function TeamCard() {
  const team = useQuery(TEAM);
  const account = useQuery(ACCOUNT);
  return (
    <p>
      {team.data?.team?.name} {account.data?.account?.plan}
    </p>
  );
}
