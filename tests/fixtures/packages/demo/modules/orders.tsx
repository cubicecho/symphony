import { gql, useQuery } from 'symphony';

const ORDERS = gql`
  query RecentOrders {
    orders(first: 5) {
      id
      total
    }
  }
`;

export default function RecentOrders() {
  const { data } = useQuery(ORDERS);
  return (
    <ul>
      {data?.orders.map((order: { id: string; total: number }) => (
        <li key={order.id}>{order.total}</li>
      ))}
    </ul>
  );
}
